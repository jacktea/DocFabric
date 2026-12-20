import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  toast,
} from "@docfabric/ui";
import type { EditorSession } from "../../editor/editorSession.ts";
import { ModalDialog } from "../patterns/index.ts";
import { ReviewerPicker } from "../members/ProjectMemberPicker.tsx";
import { useEditorialReviewerCandidates } from "./useEditorialReviewerCandidates.ts";

export interface ReviewerAssignmentBarProps {
  session: EditorSession;
  disabled?: boolean;
  compact?: boolean;
}

/**
 * Review-state assignment strip: shows the current assigned reviewer and
 * exposes reassign / take-over / clear actions backed by the Document-scoped
 * reviewer endpoint with strong concurrency and idempotency guards.
 */
export function ReviewerAssignmentBar({
  session,
  disabled = false,
  compact = false,
}: ReviewerAssignmentBarProps) {
  const editorial = session.snapshot.editorial.value;
  const assignedId = editorial.assignedReviewerUserId ?? null;
  const principalId = session.snapshot.document.authorization.principalId;
  const canAssign =
    !disabled &&
    !session.busy &&
    !session.offline &&
    !session.snapshot.frozen &&
    (session.snapshot.actions.includes("submit_review") ||
      session.snapshot.actions.includes("approve"));
  const canTakeOver =
    canAssign &&
    session.snapshot.actions.includes("approve") &&
    Boolean(principalId) &&
    assignedId !== principalId;
  const [reassignOpen, setReassignOpen] = useState(false);
  const [selectedReviewerId, setSelectedReviewerId] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);

  const candidatesState = useEditorialReviewerCandidates(
    session.service,
    session.snapshot.document.documentId,
    reassignOpen,
  );

  useEffect(() => {
    if (reassignOpen) {
      setSelectedReviewerId(assignedId ?? "");
      setActionError("");
    }
  }, [reassignOpen, assignedId]);

  const assignedLabel = useMemo(() => {
    if (editorial.assignedReviewerDisplayName) {
      return editorial.assignedReviewerDisplayName;
    }
    if (assignedId) return "已移除成员";
    return "尚未指派审阅人";
  }, [assignedId, editorial.assignedReviewerDisplayName]);

  if (!session.isInReview) return null;

  const runAssignment = async (
    reviewerUserId: string | null,
    success: string,
  ) => {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await session.assignReviewer(reviewerUserId);
      toast.success(success);
      setReassignOpen(false);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "审阅指派更新失败，请重试。",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div
        data-testid="editor-reviewer-banner"
        className={
          compact
            ? "flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1.5 text-xs"
            : "flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2 text-xs"
        }
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <ConsoleIcon name="fact_check" size={14} className="text-primary" />
            指派审阅人
          </span>
          <span
            data-testid="editor-assigned-reviewer"
            className={
              assignedId
                ? "rounded bg-accent px-1.5 py-0.5 font-medium text-accent-foreground"
                : "text-muted-foreground"
            }
          >
            {assignedLabel}
          </span>
          {editorial.assignedAt && (
            <span className="text-muted-foreground">
              · 指派于 {new Date(editorial.assignedAt).toLocaleString("zh-CN")}
            </span>
          )}
          {typeof editorial.unresolvedAnnotationCount === "number" &&
            editorial.unresolvedAnnotationCount > 0 && (
              <span className="text-warning-surface-foreground">
                · 未解决批注 {editorial.unresolvedAnnotationCount} 条
              </span>
            )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {canAssign && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              data-testid="editor-reassign-reviewer-btn"
              onClick={() => setReassignOpen(true)}
            >
              改派审阅人
            </Button>
          )}
          {canTakeOver && (
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busy}
              data-testid="editor-take-reviewer-btn"
              onClick={() =>
                void runAssignment(principalId, "已由你接单审阅该文档。")
              }
            >
              由我接单
            </Button>
          )}
          {canAssign && assignedId && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              data-testid="editor-clear-reviewer-btn"
              onClick={() =>
                void runAssignment(null, "已取消该文档的审阅指派。")
              }
            >
              取消指派
            </Button>
          )}
        </div>
        {actionError && (
          <Alert
            variant="destructive"
            role="alert"
            className="basis-full py-1.5"
          >
            <ConsoleIcon name="error" size={14} />
            <AlertDescription className="text-xs">
              {actionError}
            </AlertDescription>
          </Alert>
        )}
      </div>

      {reassignOpen && (
        <ModalDialog
          label="改派审阅人"
          title="改派审阅人"
          layout="panel"
          size="md"
          onClose={() => {
            if (!busy) setReassignOpen(false);
          }}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setReassignOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="default"
                disabled={busy}
                data-testid="editor-reassign-reviewer-confirm"
                onClick={() =>
                  void runAssignment(
                    selectedReviewerId || null,
                    selectedReviewerId
                      ? "已更新指派审阅人。"
                      : "已取消审阅指派。",
                  )
                }
              >
                {selectedReviewerId ? "保存改派" : "清除指派"}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-muted-foreground">
              仅列出当前对该文档具备审阅权限的活跃项目成员；留空并确认可取消指派。
            </p>
            <ReviewerPicker
              candidates={candidatesState.candidates}
              value={selectedReviewerId}
              onChange={setSelectedReviewerId}
              loading={candidatesState.loading}
              error={candidatesState.error}
              disabled={busy}
              placeholder="选择具备该文档审阅资格的成员…"
              data-testid="editor-reassign-reviewer-picker"
            />
            {actionError && (
              <Alert variant="destructive" role="alert">
                <AlertDescription className="text-xs">
                  {actionError}
                </AlertDescription>
              </Alert>
            )}
          </div>
        </ModalDialog>
      )}
    </>
  );
}
