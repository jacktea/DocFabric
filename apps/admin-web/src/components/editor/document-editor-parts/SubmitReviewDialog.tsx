import { useState } from "react";
import { Alert, AlertDescription, Button, ConsoleIcon } from "@docfabric/ui";
import type { EditorSession } from "../../../editor/editorSession.ts";
import { ModalDialog } from "../../patterns/index.ts";
import { ReviewerPicker } from "../../members/ProjectMemberPicker.tsx";
import { useEditorialReviewerCandidates } from "../useEditorialReviewerCandidates.ts";

export interface SubmitReviewDialogProps {
  session: EditorSession;
  locale: string;
  draftTitle: string;
  reviewIntent?: boolean;
  onClose: () => void;
  onSubmitted?: () => void;
}

/**
 * Submit-for-review confirmation with an optional Document-scoped reviewer
 * picker. Confirms freezing the current draft revision without approving or
 * publishing it.
 */
export function SubmitReviewDialog({
  session,
  locale,
  draftTitle,
  reviewIntent = false,
  onClose,
  onSubmitted,
}: SubmitReviewDialogProps) {
  const [reviewerUserId, setReviewerUserId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const candidates = useEditorialReviewerCandidates(
    session.service,
    session.snapshot.document.documentId,
    true,
  );

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await session.submit(reviewerUserId || null);
      onSubmitted?.();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "提交审核失败，请稍后重试。",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      label="提交精确修订审核"
      title="提交精确修订审核"
      layout="panel"
      size="md"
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
            variant="default"
            loading={submitting}
            data-testid="submit-review-confirm-btn"
            onClick={() => void handleSubmit()}
          >
            确认提交审核
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[13px] leading-relaxed text-foreground">
          确认后保存当前草稿，创建不可变修订，并以该精确修订作为审核目标。批准后由站点单独发布。
        </p>
        {reviewIntent && (
          <Alert variant="warning">
            <ConsoleIcon name="warning" size={16} />
            <AlertDescription data-testid="governance-review-intent">
              本次复核发起自内容治理清单：确认后会保存当前草稿、冻结精确修订并提交审核；不创建工单，也不会自动下线或改变当前线上
              Publication。
            </AlertDescription>
          </Alert>
        )}
        <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-sm font-semibold text-foreground">
          {draftTitle} · {locale}
        </div>
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-foreground">
            指派审阅人（可选）
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            仅列出当前对该文档具备实时审阅权的活跃项目成员；可留空并在审核中再指派或改派。
          </p>
          <ReviewerPicker
            candidates={candidates.candidates}
            value={reviewerUserId}
            onChange={setReviewerUserId}
            loading={candidates.loading}
            error={candidates.error}
            disabled={submitting}
            placeholder="选择审阅人（可留空）…"
            data-testid="submit-review-reviewer-picker"
          />
        </div>
        {error && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
}
