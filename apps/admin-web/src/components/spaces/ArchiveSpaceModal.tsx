import { useState } from "react";
import type { SpaceItem } from "../../types.ts";
import { ConfirmAction } from "../patterns/ConfirmAction.tsx";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";

interface ArchiveSpaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  space: SpaceItem;
  onConfirmArchive: () => Promise<void>;
}

export function ArchiveSpaceModal({
  isOpen,
  onClose,
  space,
  onConfirmArchive,
}: ArchiveSpaceModalProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const focus = useDialogFocus();

  const close = () => {
    if (submitting) return;
    setError(null);
    onClose();
  };

  const confirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirmArchive();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "归档知识空间失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ConfirmAction
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      {...focus}
      ariaLabel="归档知识空间"
      title={`归档“${space.name}”？`}
      description="归档后，空间内的文档和集合变为只读。后续站点构建默认排除此空间，既有线上站点继续可访问。"
      details={
        <>
          <p>历史修订和发布制品保留。当前版本不支持在管理端恢复归档空间。</p>
          {error && (
            <p
              role="alert"
              className="mt-2 text-destructive-surface-foreground"
            >
              {error}
            </p>
          )}
        </>
      }
      confirmLabel="确认归档此空间"
      confirming={submitting}
      onConfirm={confirm}
    />
  );
}
