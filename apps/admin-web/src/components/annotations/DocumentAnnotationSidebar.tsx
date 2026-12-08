import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ResolvedAnnotationAnchor } from "@docfabric/kdoc-editor/core";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Sheet,
  SheetContent,
  SheetTitle,
} from "@docfabric/ui";
import {
  INLINE_INSPECTOR_MIN_WIDTH,
  useContainerBreakpoint,
} from "../layout/useContainerBreakpoint.ts";
import type {
  DocumentAnnotationAnchor,
  DocumentAnnotationAnchorContext,
  DocumentAnnotationMentionCandidate,
  DocumentAnnotationThread,
  DocumentAnnotationThreadStatusFilter,
} from "../../services/annotationService.ts";
import { AnnotationBodyText } from "./AnnotationBodyText.tsx";
import { AnnotationMentionTextarea } from "./AnnotationMentionTextarea.tsx";
import {
  formatAnnotationAnchorQuote,
  formatAnnotationContextLabel,
  formatAnnotationRelativeTime,
  orderAndFilterAnnotationThreads,
  type OrderedAnnotationThreadItem,
} from "./annotationMentionModel.ts";

export interface AnnotationDraftRequest {
  anchor: DocumentAnnotationAnchor;
  anchorContext?: DocumentAnnotationAnchorContext | null;
}

export interface DocumentAnnotationSidebarProps {
  open: boolean;
  onClose: () => void;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  containerRef?: React.RefObject<HTMLElement | null>;
  forceDrawer?: boolean;
  threads: readonly DocumentAnnotationThread[];
  resolvedAnchors: readonly ResolvedAnnotationAnchor[];
  loading?: boolean;
  loadError?: string;
  onRetryLoad?: () => void;
  filter: DocumentAnnotationThreadStatusFilter;
  onFilterChange: (filter: DocumentAnnotationThreadStatusFilter) => void;
  activeThreadId: string | null;
  deepLinkFocus?: { threadId: string; seq: number } | null;
  onSelectThread: (thread: DocumentAnnotationThread) => void;
  draftRequest: AnnotationDraftRequest | null;
  onFocusDraft?: () => void;
  onCancelDraft: () => void;
  editorDirty?: boolean;
  archived?: boolean;
  offline?: boolean;
  fetchMentionCandidates: (
    query: string,
    signal?: AbortSignal,
  ) => Promise<DocumentAnnotationMentionCandidate[]>;
  onCreateThread: (input: {
    anchor: DocumentAnnotationAnchor;
    anchorContext?: DocumentAnnotationAnchorContext | null;
    body: string;
    mentionedUserIds: string[];
  }) => Promise<void>;
  onCreateComment: (input: {
    threadId: string;
    body: string;
    mentionedUserIds: string[];
  }) => Promise<void>;
  onUpdateComment: (input: {
    threadId: string;
    commentId: string;
    body: string;
    mentionedUserIds: string[];
    etag: string;
  }) => Promise<void>;
  onDeleteComment: (input: {
    threadId: string;
    commentId: string;
    etag?: string;
  }) => Promise<void>;
  onResolveThread: (thread: DocumentAnnotationThread) => Promise<void>;
  onReopenThread: (thread: DocumentAnnotationThread) => Promise<void>;
  onDeleteThread: (thread: DocumentAnnotationThread) => Promise<void>;
}

/**
 * Shared document annotation sidebar supporting wide-screen inline docking,
 * compact right Sheet drawer with focus restoration, `@mention` composition,
 * `detached` fallback cards, and strict role/archive action gating.
 */
export const DocumentAnnotationSidebar: React.FC<
  DocumentAnnotationSidebarProps
> = ({
  open,
  onClose,
  triggerRef,
  containerRef,
  forceDrawer = false,
  threads,
  resolvedAnchors,
  loading = false,
  loadError = "",
  onRetryLoad,
  filter,
  onFilterChange,
  activeThreadId,
  deepLinkFocus = null,
  onSelectThread,
  draftRequest,
  onFocusDraft,
  onCancelDraft,
  editorDirty = false,
  archived = false,
  offline = false,
  fetchMentionCandidates,
  onCreateThread,
  onCreateComment,
  onUpdateComment,
  onDeleteComment,
  onResolveThread,
  onReopenThread,
  onDeleteThread,
}) => {
  const panelId = useId();
  const containerCompact = useContainerBreakpoint(
    containerRef,
    INLINE_INSPECTOR_MIN_WIDTH,
  );
  const compact = forceDrawer || containerCompact;
  const readOnly = archived || offline;
  const inlinePanelRef = useRef<HTMLElement>(null);
  const threadCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const handledDeepLinkFocusKeyRef = useRef("");

  const [draftBody, setDraftBody] = useState("");
  const [draftMentions, setDraftMentions] = useState<string[]>([]);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState("");

  const [replyBodies, setReplyBodies] = useState<Record<string, string>>({});
  const [replyMentions, setReplyMentions] = useState<Record<string, string[]>>(
    {},
  );
  const [replyBusyId, setReplyBusyId] = useState<string | null>(null);
  const [threadActionBusyId, setThreadActionBusyId] = useState<string | null>(
    null,
  );
  const [confirmDeleteThreadId, setConfirmDeleteThreadId] = useState<
    string | null
  >(null);
  const [threadErrors, setThreadErrors] = useState<Record<string, string>>({});
  // 单条批注卡片的纵向折叠状态：未记录时跟随 activeThreadId（激活即展开），
  // 用户手动折叠后以显式状态为准，避免切换激活线程时反复弹开。
  const [threadExpansion, setThreadExpansion] = useState<
    Record<string, boolean>
  >({});

  const [editingComment, setEditingComment] = useState<{
    threadId: string;
    commentId: string;
    etag: string;
    body: string;
    mentionedUserIds: string[];
  } | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  // Reset draft error when a new draft anchor arrives.
  useEffect(() => {
    setDraftError("");
  }, [draftRequest]);

  // Scroll the active thread card into view inside the sidebar.
  useEffect(() => {
    if (!open || !activeThreadId) return;
    const cardEl = threadCardRefs.current.get(activeThreadId);
    if (cardEl && typeof cardEl.scrollIntoView === "function") {
      cardEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [open, activeThreadId]);

  // When deep-linking to a detached thread, scroll and move keyboard focus to its sidebar card.
  useEffect(() => {
    if (!open || !deepLinkFocus) return;
    const targetId = deepLinkFocus.threadId;
    const focusKey = `${deepLinkFocus.seq}:${compact ? "sheet" : "aside"}`;
    if (handledDeepLinkFocusKeyRef.current === focusKey) return;

    const anchorInfo = resolvedAnchors.find((r) => r.threadId === targetId);
    if (threads.length > 0 && resolvedAnchors.length === 0) {
      return;
    }

    const isDetached = !anchorInfo || anchorInfo.resolvedState === "detached";
    // 深链定位必须展开目标卡片，避免用户此前手动折叠后只看到标题。
    setThreadExpansion((prev) =>
      prev[targetId] === true ? prev : { ...prev, [targetId]: true },
    );
    let cancelled = false;
    let rafId = 0;
    let attempts = 0;

    const applyFocus = () => {
      if (cancelled) return;
      const cardEl = threadCardRefs.current.get(targetId);
      if (!cardEl || !cardEl.isConnected) {
        if (attempts < 4 && typeof requestAnimationFrame === "function") {
          attempts += 1;
          rafId = requestAnimationFrame(applyFocus);
        }
        return;
      }
      handledDeepLinkFocusKeyRef.current = focusKey;
      if (typeof cardEl.scrollIntoView === "function") {
        cardEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
      if (!isDetached) return;
      const focusTarget =
        cardEl.querySelector<HTMLElement>(
          `[data-testid="annotation-thread-focus-${targetId}"]`,
        ) ?? cardEl;
      focusTarget.focus({ preventScroll: true });
    };

    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(applyFocus);
      return () => {
        cancelled = true;
        cancelAnimationFrame(rafId);
      };
    }
    applyFocus();
    return undefined;
  }, [open, compact, deepLinkFocus, resolvedAnchors, threads.length]);

  const { anchored, detached, openCount, resolvedCount } = useMemo(
    () => orderAndFilterAnnotationThreads(threads, resolvedAnchors, filter),
    [threads, resolvedAnchors, filter],
  );

  const restoreTriggerFocus = () => {
    const focusEl = () => {
      triggerRef?.current?.focus({ preventScroll: true });
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(focusEl);
    } else {
      focusEl();
    }
  };

  const handleClose = () => {
    onClose();
    restoreTriggerFocus();
  };

  if (!open) return null;

  const submitDraft = async () => {
    if (!draftRequest || readOnly || draftBusy) return;
    const trimmed = draftBody.trim();
    if (!trimmed) {
      setDraftError("请输入批注内容后再发布。");
      return;
    }
    setDraftBusy(true);
    setDraftError("");
    try {
      await onCreateThread({
        anchor: draftRequest.anchor,
        anchorContext: draftRequest.anchorContext,
        body: trimmed,
        mentionedUserIds: draftMentions,
      });
      setDraftBody("");
      setDraftMentions([]);
    } catch (err: unknown) {
      setDraftError(
        err instanceof Error ? err.message : "发布批注失败，输入内容已保留。",
      );
    } finally {
      setDraftBusy(false);
    }
  };

  const submitReply = async (threadId: string) => {
    if (readOnly || replyBusyId) return;
    const raw = replyBodies[threadId] ?? "";
    const trimmed = raw.trim();
    if (!trimmed) {
      setThreadErrors((prev) => ({
        ...prev,
        [threadId]: "请输入回复内容后再发送。",
      }));
      return;
    }
    setReplyBusyId(threadId);
    setThreadErrors((prev) => ({ ...prev, [threadId]: "" }));
    try {
      await onCreateComment({
        threadId,
        body: trimmed,
        mentionedUserIds: replyMentions[threadId] ?? [],
      });
      setReplyBodies((prev) => ({ ...prev, [threadId]: "" }));
      setReplyMentions((prev) => ({ ...prev, [threadId]: [] }));
    } catch (err: unknown) {
      setThreadErrors((prev) => ({
        ...prev,
        [threadId]:
          err instanceof Error ? err.message : "发送回复失败，您的输入已保留。",
      }));
    } finally {
      setReplyBusyId(null);
    }
  };

  const saveCommentEdit = async () => {
    if (!editingComment || readOnly || editBusy) return;
    const trimmed = editingComment.body.trim();
    if (!trimmed) {
      setThreadErrors((prev) => ({
        ...prev,
        [editingComment.threadId]: "评论正文不能为空。",
      }));
      return;
    }
    setEditBusy(true);
    setThreadErrors((prev) => ({
      ...prev,
      [editingComment.threadId]: "",
    }));
    try {
      await onUpdateComment({
        threadId: editingComment.threadId,
        commentId: editingComment.commentId,
        body: trimmed,
        mentionedUserIds: editingComment.mentionedUserIds,
        etag: editingComment.etag,
      });
      setEditingComment(null);
    } catch (err: unknown) {
      setThreadErrors((prev) => ({
        ...prev,
        [editingComment.threadId]:
          err instanceof Error ? err.message : "更新评论失败。",
      }));
    } finally {
      setEditBusy(false);
    }
  };

  const runThreadAction = async (threadId: string, fn: () => Promise<void>) => {
    if (readOnly || threadActionBusyId) return;
    setThreadActionBusyId(threadId);
    setThreadErrors((prev) => ({ ...prev, [threadId]: "" }));
    try {
      await fn();
    } catch (err: unknown) {
      setThreadErrors((prev) => ({
        ...prev,
        [threadId]: err instanceof Error ? err.message : "批注操作失败。",
      }));
    } finally {
      setThreadActionBusyId(null);
    }
  };

  const selectThreadAndExpand = (
    thread: DocumentAnnotationThread,
    options?: { forceLocate?: boolean },
  ) => {
    setThreadExpansion((prev) =>
      prev[thread.threadId] === true
        ? prev
        : { ...prev, [thread.threadId]: true },
    );
    // 已是当前激活的未解决批注且点击落在评论区时避免反复滚动；
    // 点击卡片标题/引文/外框或已解决批注时始终执行文档跳转定位。
    if (
      options?.forceLocate ||
      thread.threadId !== activeThreadId ||
      thread.status === "resolved"
    ) {
      onSelectThread(thread);
    }
  };

  const hasExpandedSelectionInside = (container: HTMLElement): boolean => {
    const selection =
      typeof window !== "undefined" ? window.getSelection() : null;
    return Boolean(
      selection &&
      !selection.isCollapsed &&
      selection.rangeCount > 0 &&
      container.contains(selection.getRangeAt(0).commonAncestorContainer),
    );
  };

  const handleThreadCardClick = (
    event: React.MouseEvent<HTMLDivElement>,
    thread: DocumentAnnotationThread,
    commentsRegionId: string,
  ) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    // 展开/折叠、解决/删除、回复输入等交互元素保持原有行为。
    if (
      target.closest(
        "button, a, input, textarea, select, label, [role='button']",
      )
    ) {
      return;
    }
    // 在卡片内拖选文字复制时不要顺手切换激活批注。
    if (hasExpandedSelectionInside(event.currentTarget)) {
      return;
    }
    const clickedInsideComments = Boolean(
      target.closest(`#${CSS.escape(commentsRegionId)}`),
    );
    selectThreadAndExpand(thread, {
      forceLocate: !clickedInsideComments || thread.status === "resolved",
    });
  };

  const handleDraftCardClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!onFocusDraft) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (
      target.closest(
        "button, a, input, textarea, select, label, [role='button']",
      )
    ) {
      return;
    }
    if (hasExpandedSelectionInside(event.currentTarget)) {
      return;
    }
    onFocusDraft();
  };

  const renderThreadCard = (item: OrderedAnnotationThreadItem) => {
    const { thread, resolvedState } = item;
    const isActive = thread.threadId === activeThreadId;
    const quoteInfo = formatAnnotationAnchorQuote(thread.anchor);
    const contextLabel = formatAnnotationContextLabel(thread.anchorContext);
    const threadErr = threadErrors[thread.threadId] ?? "";
    const isBusy = threadActionBusyId === thread.threadId;
    const replyText = replyBodies[thread.threadId] ?? "";
    const isExpanded = threadExpansion[thread.threadId] ?? isActive;
    const commentsRegionId = `${panelId}-thread-${thread.threadId}-comments`;
    const visibleCommentCount = thread.comments.filter(
      (comment) => comment.deletedAt === null,
    ).length;

    return (
      <div
        key={thread.threadId}
        tabIndex={-1}
        ref={(el) => {
          if (el) threadCardRefs.current.set(thread.threadId, el);
          else threadCardRefs.current.delete(thread.threadId);
        }}
        data-testid={`annotation-thread-${thread.threadId}`}
        data-annotation-state={resolvedState}
        data-annotation-expanded={isExpanded ? "true" : "false"}
        onClick={(event) =>
          handleThreadCardClick(event, thread, commentsRegionId)
        }
        className={`cursor-pointer rounded-lg border p-3 transition-colors ${
          isActive
            ? "border-primary bg-accent/25 ring-1 ring-primary/30"
            : "border-border bg-card hover:border-border/80"
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid={`annotation-thread-focus-${thread.threadId}`}
            className="h-auto min-w-0 flex-1 justify-start gap-1.5 px-1 py-0.5 text-left hover:bg-transparent"
            onClick={() => selectThreadAndExpand(thread, { forceLocate: true })}
          >
            <span className="truncate text-xs font-semibold text-foreground">
              {thread.createdBy?.displayName ?? "已移除成员"}
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              · {formatAnnotationRelativeTime(thread.createdAt)}
            </span>
          </Button>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
            {!isExpanded && (
              <span
                className="text-[10px] text-muted-foreground"
                data-testid={`annotation-thread-summary-${thread.threadId}`}
              >
                {visibleCommentCount > 0
                  ? `${visibleCommentCount} 条评论`
                  : "暂无评论"}
              </span>
            )}
            {resolvedState === "detached" && (
              <Badge
                variant="outline"
                data-testid="annotation-detached-badge"
                className="px-1.5 py-0 text-[10px] text-muted-foreground"
              >
                原文已变更
              </Badge>
            )}
            <Badge
              variant={thread.status === "open" ? "warning" : "success"}
              className="px-1.5 py-0 text-[10px]"
            >
              {thread.status === "open" ? "未解决" : "已解决"}
            </Badge>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="h-6 w-6 shrink-0 text-muted-foreground"
              aria-expanded={isExpanded}
              aria-controls={commentsRegionId}
              aria-label={isExpanded ? "折叠此批注" : "展开此批注"}
              title={isExpanded ? "折叠评论与回复" : "展开评论与回复"}
              data-testid={`annotation-thread-toggle-${thread.threadId}`}
              onClick={(event) => {
                event.stopPropagation();
                setThreadExpansion((prev) => ({
                  ...prev,
                  [thread.threadId]: !isExpanded,
                }));
              }}
            >
              <ConsoleIcon
                name={isExpanded ? "expand_less" : "expand_more"}
                size={14}
              />
            </Button>
          </div>
        </div>

        {contextLabel && (
          <div className="mt-1 px-1 text-[10px] text-muted-foreground">
            {contextLabel}
          </div>
        )}

        <div className="mt-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          <div className="mb-0.5 font-medium text-foreground/80">
            {quoteInfo.kindLabel}
          </div>
          <div className="line-clamp-3 break-words">“{quoteInfo.quote}”</div>
        </div>

        {!readOnly &&
          ((thread.status === "open" && thread.canResolve) ||
            (thread.status === "resolved" && thread.canReopen) ||
            thread.canDelete) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {thread.status === "open" && thread.canResolve && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={isBusy}
                  data-testid={`annotation-resolve-${thread.threadId}`}
                  onClick={() =>
                    void runThreadAction(thread.threadId, () =>
                      onResolveThread(thread),
                    )
                  }
                >
                  <ConsoleIcon name="check" size={12} />
                  <span>解决</span>
                </Button>
              )}
              {thread.status === "resolved" && thread.canReopen && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={isBusy}
                  data-testid={`annotation-reopen-${thread.threadId}`}
                  onClick={() =>
                    void runThreadAction(thread.threadId, () =>
                      onReopenThread(thread),
                    )
                  }
                >
                  <ConsoleIcon name="restart_alt" size={12} />
                  <span>重新打开</span>
                </Button>
              )}
              {thread.canDelete &&
                (confirmDeleteThreadId === thread.threadId ? (
                  <div className="ml-auto flex items-center gap-1">
                    <Button
                      type="button"
                      variant="destructive"
                      size="xs"
                      disabled={isBusy}
                      data-testid={`annotation-delete-confirm-${thread.threadId}`}
                      onClick={() =>
                        void runThreadAction(thread.threadId, async () => {
                          await onDeleteThread(thread);
                          setConfirmDeleteThreadId(null);
                        })
                      }
                    >
                      确认删除
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={isBusy}
                      onClick={() => setConfirmDeleteThreadId(null)}
                    >
                      取消
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={isBusy}
                    data-testid={`annotation-delete-thread-${thread.threadId}`}
                    className="ml-auto text-muted-foreground hover:text-destructive"
                    onClick={() => setConfirmDeleteThreadId(thread.threadId)}
                  >
                    <ConsoleIcon name="delete" size={12} />
                    <span>删除</span>
                  </Button>
                ))}
            </div>
          )}

        <div id={commentsRegionId} hidden={!isExpanded}>
          <ol
            aria-label="批注评论列表"
            className="mt-3 space-y-2.5 border-t border-border/70 pt-2.5"
          >
            {thread.comments.map((comment) => {
              const isDeleted = comment.deletedAt !== null;
              const isEditing = editingComment?.commentId === comment.commentId;

              return (
                <li
                  key={comment.commentId}
                  data-testid={`annotation-comment-${comment.commentId}`}
                  className="space-y-1 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">
                        {comment.author?.displayName ?? "已移除成员"}
                      </span>
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        {formatAnnotationRelativeTime(comment.createdAt)}
                      </span>
                      {comment.editedAt && !isDeleted && (
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          (已编辑)
                        </span>
                      )}
                    </div>
                    {!readOnly && !isDeleted && !isEditing && (
                      <div className="flex shrink-0 items-center gap-1">
                        {comment.canEdit && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            data-testid={`annotation-edit-comment-${comment.commentId}`}
                            className="h-5 px-1.5 text-[11px] text-muted-foreground"
                            onClick={() =>
                              setEditingComment({
                                threadId: thread.threadId,
                                commentId: comment.commentId,
                                etag: comment.etag,
                                body: comment.body,
                                mentionedUserIds: comment.mentions.map(
                                  (m) => m.userId,
                                ),
                              })
                            }
                          >
                            编辑
                          </Button>
                        )}
                        {!comment.isRoot && comment.canDelete && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={isBusy}
                            data-testid={`annotation-delete-comment-${comment.commentId}`}
                            className="h-5 px-1.5 text-[11px] text-muted-foreground hover:text-destructive"
                            onClick={() =>
                              void runThreadAction(thread.threadId, () =>
                                onDeleteComment({
                                  threadId: thread.threadId,
                                  commentId: comment.commentId,
                                  etag: comment.etag,
                                }),
                              )
                            }
                          >
                            删除
                          </Button>
                        )}
                      </div>
                    )}
                  </div>

                  {isDeleted ? (
                    <p className="italic text-muted-foreground">该回复已删除</p>
                  ) : isEditing && editingComment ? (
                    <div className="space-y-1.5 pt-1">
                      <AnnotationMentionTextarea
                        value={editingComment.body}
                        disabled={editBusy}
                        autoFocus
                        rows={2}
                        ariaLabel="编辑评论内容"
                        testId={`annotation-edit-input-${comment.commentId}`}
                        fetchCandidates={fetchMentionCandidates}
                        onChange={(nextBody, ids) =>
                          setEditingComment((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  body: nextBody,
                                  mentionedUserIds: ids,
                                }
                              : null,
                          )
                        }
                        onSubmitShortcut={() => void saveCommentEdit()}
                        onEscape={() => setEditingComment(null)}
                      />
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={editBusy}
                          onClick={() => setEditingComment(null)}
                        >
                          取消
                        </Button>
                        <Button
                          type="button"
                          variant="default"
                          size="xs"
                          disabled={editBusy}
                          data-testid={`annotation-edit-save-${comment.commentId}`}
                          onClick={() => void saveCommentEdit()}
                        >
                          {editBusy ? "保存中…" : "保存"}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <AnnotationBodyText
                      body={comment.body}
                      mentions={comment.mentions}
                    />
                  )}
                </li>
              );
            })}
          </ol>

          {!readOnly && (
            <div className="mt-3 space-y-1.5 border-t border-border/70 pt-2.5">
              <AnnotationMentionTextarea
                value={replyText}
                disabled={replyBusyId === thread.threadId}
                rows={2}
                placeholder="回复批注，输入 @ 可提及成员…"
                ariaLabel="回复批注"
                testId={`annotation-reply-input-${thread.threadId}`}
                fetchCandidates={fetchMentionCandidates}
                onChange={(nextBody, ids) => {
                  setReplyBodies((prev) => ({
                    ...prev,
                    [thread.threadId]: nextBody,
                  }));
                  setReplyMentions((prev) => ({
                    ...prev,
                    [thread.threadId]: ids,
                  }));
                }}
                onSubmitShortcut={() => void submitReply(thread.threadId)}
              />
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={
                    replyBusyId === thread.threadId || !replyText.trim()
                  }
                  data-testid={`annotation-reply-submit-${thread.threadId}`}
                  onClick={() => void submitReply(thread.threadId)}
                >
                  {replyBusyId === thread.threadId ? "发送中…" : "回复"}
                </Button>
              </div>
            </div>
          )}
        </div>

        {/*
         * 操作/回复失败提示放在折叠区之外：折叠状态下仍必须让用户看到
         * “解决/删除/回复”失败原因，而不是被 hidden 一并吞掉。
         */}
        {threadErr && (
          <Alert variant="destructive" role="alert" className="mt-2 py-1.5">
            <ConsoleIcon name="error" size={14} />
            <AlertDescription className="text-[11px]">
              {threadErr}
            </AlertDescription>
          </Alert>
        )}
      </div>
    );
  };

  const sidebarHeader = (
    <header className="editor-properties-header">
      <div className="flex items-center gap-2">
        <ConsoleIcon name="comment" size={15} className="text-primary" />
        <h2 id={`${panelId}-title`}>批注</h2>
        {openCount > 0 && (
          <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
            {openCount}
          </Badge>
        )}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="收起批注"
        data-testid="annotation-sidebar-close"
        onClick={handleClose}
      >
        <ConsoleIcon name="close" size={16} />
      </Button>
    </header>
  );

  const sidebarBody = (
    <div
      id={`${panelId}-threads`}
      role="tabpanel"
      aria-labelledby={`${panelId}-filter-${filter}`}
      className="editor-properties-body space-y-3"
    >
      {archived && (
        <Alert
          variant="info"
          role="status"
          data-testid="annotation-archived-banner"
        >
          <ConsoleIcon name="archive" size={15} />
          <AlertDescription className="text-xs leading-relaxed">
            当前文档或所属空间已归档，批注处于只读状态，不可新增、回复或修改。
          </AlertDescription>
        </Alert>
      )}
      {!archived && offline && (
        <Alert variant="warning" role="status">
          <ConsoleIcon name="warning" size={15} />
          <AlertDescription className="text-xs leading-relaxed">
            当前处于离线状态，批注写入操作已暂停。
          </AlertDescription>
        </Alert>
      )}

      {/*
       * 批注状态筛选。使用显式 role="tablist"/"tab" + aria-controls 绑定真实
       * 存在的 role="tabpanel" 容器：Radix `Tabs` 在没有 `TabsContent` 时会
       * 生成悬空的 aria-controls（axe aria-valid-attr-value，critical）。
       */}
      <div
        role="tablist"
        aria-label="批注状态筛选"
        className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-muted p-[3px] text-muted-foreground"
      >
        {(
          [
            { value: "open", label: `未解决 (${openCount})` },
            { value: "resolved", label: `已解决 (${resolvedCount})` },
            { value: "all", label: `全部 (${threads.length})` },
          ] as const
        ).map((tab) => {
          const active = filter === tab.value;
          return (
            <Button
              key={tab.value}
              type="button"
              role="tab"
              id={`${panelId}-filter-${tab.value}`}
              aria-selected={active}
              aria-controls={`${panelId}-threads`}
              tabIndex={active ? 0 : -1}
              variant={active ? "secondary" : "ghost"}
              size="xs"
              data-testid={`annotation-filter-${tab.value}`}
              data-state={active ? "active" : "inactive"}
              className={`h-7 flex-1 text-xs ${
                active
                  ? "bg-surface text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() =>
                onFilterChange(
                  tab.value as DocumentAnnotationThreadStatusFilter,
                )
              }
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft")
                  return;
                event.preventDefault();
                const order = ["open", "resolved", "all"] as const;
                const currentIndex = order.indexOf(tab.value);
                const delta = event.key === "ArrowRight" ? 1 : -1;
                const nextIndex =
                  (currentIndex + delta + order.length) % order.length;
                const next = order[nextIndex];
                onFilterChange(next);
                requestAnimationFrame(() => {
                  document.getElementById(`${panelId}-filter-${next}`)?.focus();
                });
              }}
            >
              {tab.label}
            </Button>
          );
        })}
      </div>

      {draftRequest && !readOnly && (
        <div
          data-testid="annotation-draft-card"
          onClick={handleDraftCardClick}
          className={`space-y-2.5 rounded-lg border border-primary/50 bg-accent/20 p-3 ${
            onFocusDraft ? "cursor-pointer" : ""
          }`}
        >
          {(() => {
            const quoteInfo = formatAnnotationAnchorQuote(draftRequest.anchor);
            const contextLabel = formatAnnotationContextLabel(
              draftRequest.anchorContext,
            );
            return (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Badge variant="info" className="px-1.5 py-0 text-[10px]">
                      {quoteInfo.kindLabel}
                    </Badge>
                    {onFocusDraft && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        data-testid="annotation-draft-focus"
                        aria-label="定位到正文中的批注位置"
                        title="定位到正文中的批注位置"
                        className="h-5 gap-1 px-1.5 text-[11px] text-primary hover:bg-primary/10"
                        onClick={() => onFocusDraft()}
                      >
                        <ConsoleIcon name="search" size={12} />
                        <span>定位正文</span>
                      </Button>
                    )}
                  </div>
                  {contextLabel && (
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {contextLabel}
                    </span>
                  )}
                </div>
                <div
                  title={onFocusDraft ? "点击定位到正文" : undefined}
                  className="rounded-md border border-border/60 bg-muted/50 px-2.5 py-1.5 text-[11px] text-muted-foreground line-clamp-3 break-words"
                >
                  “{quoteInfo.quote}”
                </div>
              </>
            );
          })()}

          {editorDirty && (
            <p className="text-[11px] leading-snug text-warning-surface-foreground">
              提示：基于未保存草稿内容批注时建议保存文档；若未保存即刷新，新块上的批注将显示为「原文已变更」。
            </p>
          )}

          <AnnotationMentionTextarea
            value={draftBody}
            disabled={draftBusy}
            autoFocus
            rows={3}
            placeholder="输入批注说明，输入 @ 可提及成员…"
            ariaLabel="新建批注内容"
            testId="annotation-draft-input"
            fetchCandidates={fetchMentionCandidates}
            onChange={(nextBody, ids) => {
              setDraftBody(nextBody);
              setDraftMentions(ids);
            }}
            onSubmitShortcut={() => void submitDraft()}
            onEscape={onCancelDraft}
          />

          {draftError && (
            <Alert variant="destructive" role="alert" className="py-1.5">
              <ConsoleIcon name="error" size={14} />
              <AlertDescription className="text-[11px]">
                {draftError}
              </AlertDescription>
            </Alert>
          )}

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={draftBusy}
              data-testid="annotation-draft-cancel"
              onClick={onCancelDraft}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={draftBusy || !draftBody.trim()}
              data-testid="annotation-draft-submit"
              onClick={() => void submitDraft()}
            >
              {draftBusy ? "发布中…" : "发布批注"}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <div
          data-testid="annotation-sidebar-loading"
          className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground"
        >
          <ConsoleIcon name="hourglass" size={15} />
          <span>正在加载文档批注…</span>
        </div>
      ) : loadError ? (
        <Alert variant="destructive" role="alert">
          <ConsoleIcon name="error" size={15} />
          <AlertDescription className="space-y-2 text-xs">
            <p>{loadError}</p>
            {onRetryLoad && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={onRetryLoad}
              >
                重试加载
              </Button>
            )}
          </AlertDescription>
        </Alert>
      ) : anchored.length === 0 && detached.length === 0 ? (
        <div
          data-testid="annotation-sidebar-empty"
          className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-8 text-center text-xs text-muted-foreground"
        >
          {filter === "open"
            ? "当前语言暂无未解决批注。在正文中划词或选择块菜单即可发起批注。"
            : filter === "resolved"
              ? "当前语言暂无已解决批注。"
              : "当前语言暂无任何批注。"}
        </div>
      ) : (
        <div className="space-y-3">
          {anchored.map((item) => renderThreadCard(item))}

          {detached.length > 0 && (
            <div
              data-testid="annotation-detached-group"
              className="space-y-2.5 pt-2"
            >
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <ConsoleIcon name="link_off" size={13} />
                <span>原文已变更 ({detached.length})</span>
              </div>
              {detached.map((item) => renderThreadCard(item))}
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (compact) {
    return (
      <Sheet
        open
        onOpenChange={(nextOpen) => {
          if (!nextOpen) handleClose();
        }}
      >
        <SheetContent
          id={panelId}
          side="right"
          showCloseButton={false}
          className="editor-properties w-[min(360px,100vw)] sm:max-w-[360px]"
          data-drawer=""
          data-testid="document-annotation-sidebar"
          aria-labelledby={`${panelId}-title`}
          onOpenAutoFocus={(event) => {
            if (deepLinkFocus && deepLinkFocus.threadId === activeThreadId) {
              const anchorInfo = resolvedAnchors.find(
                (r) => r.threadId === deepLinkFocus.threadId,
              );
              if (!anchorInfo || anchorInfo.resolvedState === "detached") {
                event.preventDefault();
              }
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            triggerRef?.current?.focus({ preventScroll: true });
          }}
        >
          <SheetTitle className="sr-only">文档批注</SheetTitle>
          {sidebarHeader}
          {sidebarBody}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <aside
      ref={inlinePanelRef}
      id={panelId}
      role="complementary"
      aria-labelledby={`${panelId}-title`}
      data-testid="document-annotation-sidebar"
      className="editor-properties w-80"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          handleClose();
        }
      }}
    >
      {sidebarHeader}
      {sidebarBody}
    </aside>
  );
};
