import React, { useState } from "react";
import { Alert, AlertDescription, Button, ConsoleIcon } from "@docfabric/ui";
import { HelpTip, ModalDialog, StatusBadge } from "../patterns/index.ts";

export interface DeleteVariantModalProps {
  open: boolean;
  entityKind: "document" | "faq";
  entityTitle: string;
  locale: string;
  editorialState: string;
  approvedRevision: number | null;
  reviewRevision: number | null;
  isDefaultLocale: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  fallbackFocusElement?: HTMLElement | null;
}

const STATE_LABELS: Record<string, string> = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};

export const DeleteVariantModal: React.FC<DeleteVariantModalProps> = ({
  open,
  entityKind,
  entityTitle,
  locale,
  editorialState,
  approvedRevision,
  reviewRevision,
  isDefaultLocale,
  onConfirm,
  onClose,
  fallbackFocusElement,
}) => {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const entityNoun = entityKind === "document" ? "文档" : "FAQ";

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除语言变体失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label={`删除语言（${locale}）`}
      title={`删除语言「${locale}」`}
      titleAction={
        <HelpTip
          label="查看删除说明"
          side="bottom"
          content={`从${entityNoun}「${entityTitle}」中移除该语言变体，并移入已删除语言区。`}
        />
      }
      layout="panel"
      size="md"
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!submitting) onClose();
      }}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            loading={submitting}
            disabled={submitting}
            data-testid="confirm-delete-variant-btn"
            onClick={() => void handleSubmit()}
          >
            {submitting ? "正在删除…" : "确认删除该语言"}
          </Button>
        </>
      }
    >
      <div className="space-y-3.5 text-xs">
        <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">{entityTitle}</span>
            <StatusBadge tone="neutral">{locale}</StatusBadge>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <span>
              当前状态：{STATE_LABELS[editorialState] ?? editorialState}
            </span>
            {approvedRevision !== null && (
              <span>· 已批准修订 #{approvedRevision}</span>
            )}
            {reviewRevision !== null && (
              <span>· 审核中修订 #{reviewRevision}</span>
            )}
          </div>
        </div>

        {isDefaultLocale && (
          <Alert variant="warning" data-testid="delete-default-locale-warning">
            <ConsoleIcon name="warning" size={16} />
            <AlertDescription className="text-xs">
              这是默认语言，删除后目录树与列表将以其余语言标题兜底并标记“未译”。
            </AlertDescription>
          </Alert>
        )}

        <Alert>
          <ConsoleIcon name="info" size={16} />
          <AlertDescription className="text-xs leading-relaxed">
            删除后该语种将从语言列表隐藏，正在进行的 AI
            翻译任务将被取消；可随时在“已删除语言”区恢复（状态回落为草稿）或重新添加该语言；不影响已激活的线上站点。
          </AlertDescription>
        </Alert>

        {error && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
};
