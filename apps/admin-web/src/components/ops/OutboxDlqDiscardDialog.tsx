import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  DialogBody,
  DialogFooter,
  Label,
  Textarea,
} from "@docfabric/ui";
import { HelpTip, ModalDialog } from "../patterns/index.ts";
import {
  OUTBOX_DISCARD_REASON_MAX,
  describeNonReplayableReason,
  validateDiscardReason,
  type OutboxDlqEvent,
} from "../../services/outboxDlqService.ts";
import { randomId } from "../../utils/randomId.ts";

export interface OutboxDlqDiscardDialogProps {
  event: OutboxDlqEvent | null;
  busy: boolean;
  errorMessage: string;
  onClose: () => void;
  onConfirm: (
    event: OutboxDlqEvent,
    reason: string,
    idempotencyKey: string,
  ) => Promise<void>;
}

export const OutboxDlqDiscardDialog: React.FC<OutboxDlqDiscardDialogProps> = ({
  event,
  busy,
  errorMessage,
  onClose,
  onConfirm,
}) => {
  const [reason, setReason] = useState("");
  const [validationError, setValidationError] = useState("");
  const keyRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setReason("");
    setValidationError("");
    keyRef.current = null;
  }, [event?.eventId]);

  if (!event) return null;

  const trimmedLength = [...reason.trim()].length;
  const nonReplayGuide = !event.replayable
    ? describeNonReplayableReason(event.nonReplayableReason)
    : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = validateDiscardReason(reason);
    if (problem) {
      setValidationError(problem);
      inputRef.current?.focus();
      return;
    }
    const fingerprint = `${event.eventId}:${reason.trim()}`;
    if (!keyRef.current || keyRef.current.fingerprint !== fingerprint) {
      keyRef.current = { fingerprint, key: randomId() };
    }
    await onConfirm(event, reason.trim(), keyRef.current.key);
  };

  return (
    <ModalDialog
      layout="panel"
      size="md"
      label="显式核销死信"
      title="显式核销死信事件"
      titleAction={
        <HelpTip
          side="bottom"
          content="核销后该事件将标记为「已核销」，后台 Worker 不再认领，不可变历史行与业务表均不会被修改或删除。"
        />
      }
      initialFocusRef={inputRef}
      onClose={() => {
        if (!busy) onClose();
      }}
      flushBody
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        data-testid="outbox-dlq-discard-form"
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <DialogBody className="space-y-4 overflow-x-hidden">
          <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
            事件：
            <code className="font-mono text-foreground">{event.eventId}</code>
            （类型：
            <code className="font-mono text-foreground">{event.eventType}</code>
            ）
          </div>

          {nonReplayGuide && (
            <Alert variant="info">
              <ConsoleIcon name="info" size={16} />
              <AlertDescription className="text-xs leading-5">
                {nonReplayGuide.guidance}
              </AlertDescription>
            </Alert>
          )}

          {errorMessage && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="outbox-discard-reason" className="text-[13px]">
                核销原因（必填，最多 {OUTBOX_DISCARD_REASON_MAX} 字）
              </Label>
              <span
                className="text-xs text-muted-foreground tabular-nums"
                data-testid="outbox-discard-char-count"
              >
                {trimmedLength} / {OUTBOX_DISCARD_REASON_MAX}
              </span>
            </div>
            <Textarea
              ref={inputRef}
              id="outbox-discard-reason"
              data-testid="outbox-discard-reason-input"
              rows={4}
              value={reason}
              disabled={busy}
              aria-invalid={Boolean(validationError) || undefined}
              placeholder="例如：站点构建已由管理员重新触发成功，旧失败事件无需保留在待处理队列。"
              onChange={(e) => {
                setReason(e.target.value);
                if (validationError) setValidationError("");
              }}
            />
            {validationError && (
              <p
                role="alert"
                className="text-xs text-destructive-surface-foreground"
              >
                {validationError}
              </p>
            )}
          </div>
        </DialogBody>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="submit"
            variant="destructive"
            data-testid="outbox-discard-submit-btn"
            disabled={busy}
          >
            {busy ? "核销中…" : "确认核销"}
          </Button>
        </DialogFooter>
      </form>
    </ModalDialog>
  );
};
