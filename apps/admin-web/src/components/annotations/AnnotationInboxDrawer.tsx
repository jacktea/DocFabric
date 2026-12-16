import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Label,
  Sheet,
  SheetContent,
  SheetTitle,
  Switch,
} from "@docfabric/ui";
import {
  emitAnnotationDeepLink,
  emitAnnotationInboxChanged,
  type AnnotationInboxItem,
  type AnnotationInboxScope,
  type AnnotationService,
  type DocumentAnnotationThreadStatusFilter,
} from "../../services/annotationService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { AsyncState, StatusBadge } from "../patterns/index.ts";
import {
  formatAnnotationAnchorQuote,
  formatAnnotationRelativeTime,
} from "./annotationMentionModel.ts";
import {
  ANNOTATION_INBOX_PAGE_SIZE,
  ANNOTATION_INBOX_SCOPE_TABS,
  ANNOTATION_INBOX_STATUS_OPTIONS,
  buildAnnotationInboxItemHash,
  describeAnnotationInboxEmptyState,
  formatUnreadMentionBadge,
  markInboxItemsReadLocally,
  mergeAnnotationInboxPages,
} from "./annotationInboxModel.ts";

export interface AnnotationInboxDrawerProps {
  open: boolean;
  projectId: string;
  projectName: string;
  demo?: boolean;
  annotationService?: AnnotationService;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onUnreadCountChange?: (count: number) => void;
  onNavigateToThread?: (item: AnnotationInboxItem, targetHash: string) => void;
}

/**
 * Project-scoped in-app Annotation Inbox drawer (`@mentioned` / `participating` /
 * `all_open` tabs, status & unread-only filters, cursor pagination, mark-read
 * sync, cross-doc/locale deep-link navigation, and Sheet focus restoration).
 */
export const AnnotationInboxDrawer: React.FC<AnnotationInboxDrawerProps> = ({
  open,
  projectId,
  projectName,
  demo = false,
  annotationService: injectedService,
  triggerRef,
  onClose,
  onUnreadCountChange,
  onNavigateToThread,
}) => {
  const consoleServices = useConsoleServices(demo);
  const service = useMemo(
    () => injectedService ?? consoleServices.annotation,
    [injectedService, consoleServices],
  );

  const titleId = useId();
  const unreadSwitchId = useId();
  const scopeTabPrefix = useId();
  const bodyPanelId = useId();

  const [scope, setScope] = useState<AnnotationInboxScope>("mentioned");
  const [status, setStatus] =
    useState<DocumentAnnotationThreadStatusFilter>("all");
  const [unreadOnly, setUnreadOnly] = useState(false);

  const [items, setItems] = useState<AnnotationInboxItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [markingThreadId, setMarkingThreadId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const skipRestoreFocusRef = useRef(false);
  const aliveRef = useRef(true);
  const fetchGenRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      fetchGenRef.current += 1;
      activeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setItems([]);
    setNextCursor(null);
    setUnreadCount(0);
    setLoadError(null);
    setActionError(null);
  }, [projectId, demo]);

  useEffect(() => {
    if (open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      skipRestoreFocusRef.current = false;
    }
  }, [open]);

  const syncUnreadCount = useCallback(
    (nextCount: number, emitEvent = false) => {
      setUnreadCount(nextCount);
      onUnreadCountChange?.(nextCount);
      if (emitEvent && projectId) {
        emitAnnotationInboxChanged({
          projectId,
          unreadMentionCount: nextCount,
        });
      }
    },
    [onUnreadCountChange, projectId],
  );

  const loadInbox = useCallback(
    async (silent = false) => {
      if (!projectId) return;
      const gen = ++fetchGenRef.current;
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      if (!silent) {
        setLoading(true);
        setLoadError(null);
      }
      setActionError(null);

      try {
        const res = await service.listProjectInbox(projectId, {
          scope,
          status,
          unreadOnly,
          limit: ANNOTATION_INBOX_PAGE_SIZE,
          signal: controller.signal,
        });
        if (
          !aliveRef.current ||
          gen !== fetchGenRef.current ||
          controller.signal.aborted
        ) {
          return;
        }
        setItems(res.items);
        setNextCursor(res.nextCursor ?? null);
        setLoadError(null);
        syncUnreadCount(res.unreadMentionCount, false);
      } catch (err: unknown) {
        if (
          !aliveRef.current ||
          gen !== fetchGenRef.current ||
          controller.signal.aborted
        ) {
          return;
        }
        setLoadError(
          err instanceof Error
            ? err.message
            : "加载批注收件箱失败，请稍后重试。",
        );
      } finally {
        if (
          aliveRef.current &&
          gen === fetchGenRef.current &&
          !controller.signal.aborted &&
          !silent
        ) {
          setLoading(false);
        }
      }
    },
    [projectId, scope, status, unreadOnly, service, syncUnreadCount],
  );

  useEffect(() => {
    if (!open) {
      activeAbortRef.current?.abort();
      return;
    }
    void loadInbox(false);
  }, [open, loadInbox]);

  const handleScopeChange = (nextScope: AnnotationInboxScope) => {
    setScope(nextScope);
    if (nextScope === "all_open" && status === "resolved") {
      setStatus("open");
    }
  };

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore || !projectId) return;
    setLoadingMore(true);
    setActionError(null);
    try {
      const res = await service.listProjectInbox(projectId, {
        scope,
        status,
        unreadOnly,
        cursor: nextCursor,
        limit: ANNOTATION_INBOX_PAGE_SIZE,
      });
      if (!aliveRef.current) return;
      setItems((prev) => mergeAnnotationInboxPages(prev, res.items));
      setNextCursor(res.nextCursor ?? null);
      syncUnreadCount(res.unreadMentionCount, false);
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      setActionError(
        err instanceof Error ? err.message : "加载更多批注失败，请稍后重试。",
      );
    } finally {
      if (aliveRef.current) setLoadingMore(false);
    }
  };

  const handleMarkOneRead = async (threadId: string) => {
    if (!projectId || markingThreadId || markingAll) return;
    setMarkingThreadId(threadId);
    setActionError(null);
    try {
      const res = await service.markProjectInboxRead(projectId, {
        threadIds: [threadId],
      });
      if (!aliveRef.current) return;
      setItems((prev) => {
        const updated = markInboxItemsReadLocally(prev, {
          threadIds: [threadId],
        });
        return unreadOnly ? updated.filter((item) => item.unread) : updated;
      });
      syncUnreadCount(res.unreadMentionCount, true);
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      setActionError(
        err instanceof Error ? err.message : "标为已读失败，请稍后重试。",
      );
    } finally {
      if (aliveRef.current) setMarkingThreadId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (!projectId || markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    setActionError(null);
    try {
      const res = await service.markProjectInboxRead(projectId, {
        markAll: true,
      });
      if (!aliveRef.current) return;
      setItems((prev) => {
        const updated = markInboxItemsReadLocally(prev, { markAll: true });
        return unreadOnly ? updated.filter((item) => item.unread) : updated;
      });
      syncUnreadCount(res.unreadMentionCount, true);
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      setActionError(
        err instanceof Error ? err.message : "全部标为已读失败，请稍后重试。",
      );
    } finally {
      if (aliveRef.current) setMarkingAll(false);
    }
  };

  const handleOpenItem = (item: AnnotationInboxItem) => {
    if (!projectId) return;
    if (item.unread) {
      setItems((prev) => {
        const updated = markInboxItemsReadLocally(prev, {
          threadIds: [item.threadId],
        });
        return unreadOnly ? updated.filter((entry) => entry.unread) : updated;
      });
      const optimisticNext = Math.max(0, unreadCount - 1);
      syncUnreadCount(optimisticNext, false);

      void service
        .markProjectInboxRead(projectId, { threadIds: [item.threadId] })
        .then((res) => {
          onUnreadCountChange?.(res.unreadMentionCount);
          emitAnnotationInboxChanged({
            projectId,
            unreadMentionCount: res.unreadMentionCount,
          });
        })
        .catch(() => {
          emitAnnotationInboxChanged({ projectId });
        });
    }

    const targetHash = buildAnnotationInboxItemHash({
      projectId,
      item,
      demo,
    });

    skipRestoreFocusRef.current = true;
    onClose();

    if (onNavigateToThread) {
      onNavigateToThread(item, targetHash);
    } else {
      window.location.hash = targetHash;
    }

    emitAnnotationDeepLink({
      projectId,
      spaceId: item.spaceId,
      documentId: item.documentId,
      locale: item.locale,
      threadId: item.threadId,
    });
  };

  const emptyCopy = describeAnnotationInboxEmptyState({
    scope,
    status,
    unreadOnly,
  });

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <SheetContent
        id="project-annotation-inbox-drawer"
        side="right"
        showCloseButton={false}
        aria-labelledby={titleId}
        aria-describedby={undefined}
        data-testid="annotation-inbox-drawer"
        className="console-palette w-full gap-0 p-0 sm:max-w-[460px]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          closeBtnRef.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (skipRestoreFocusRef.current) {
            skipRestoreFocusRef.current = false;
            return;
          }
          const target =
            triggerRef?.current ??
            (previousFocusRef.current?.isConnected
              ? previousFocusRef.current
              : null);
          target?.focus({ preventScroll: true });
        }}
      >
        <SheetTitle className="sr-only">批注收件箱</SheetTitle>

        {/* Drawer Header */}
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-primary/25 bg-accent text-primary">
              <ConsoleIcon name="inbox" size={15} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id={titleId}
                  className="truncate text-sm font-semibold text-foreground"
                >
                  批注收件箱
                </h2>
                {unreadCount > 0 && (
                  <Badge
                    variant="warning"
                    data-testid="annotation-inbox-unread-summary"
                    className="px-1.5 py-0 font-mono text-[10px] leading-4"
                  >
                    {formatUnreadMentionBadge(unreadCount)} 未读
                  </Badge>
                )}
              </div>
              <p className="truncate text-[11px] text-muted-foreground">
                {projectName} · 仅展示当前有阅读权限的文档批注
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={loading || markingAll || unreadCount === 0}
              data-testid="annotation-inbox-mark-all-read"
              onClick={() => void handleMarkAllRead()}
            >
              <ConsoleIcon name="check" size={13} />
              <span>{markingAll ? "处理中…" : "全部标为已读"}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={loading}
              data-testid="annotation-inbox-refresh"
              aria-label="刷新批注收件箱"
              onClick={() => void loadInbox(false)}
            >
              <ConsoleIcon
                name="refresh"
                size={14}
                className={loading ? "animate-spin" : undefined}
              />
            </Button>
            <Button
              ref={closeBtnRef}
              type="button"
              variant="ghost"
              size="icon-xs"
              data-testid="annotation-inbox-close"
              aria-label="关闭批注收件箱"
              onClick={onClose}
            >
              <ConsoleIcon name="close" size={16} />
            </Button>
          </div>
        </header>

        {/* Scope Tabs & Secondary Filters */}
        <div className="shrink-0 space-y-2.5 border-b border-border bg-surface px-4 py-2.5">
          <div
            role="tablist"
            aria-label="批注收件箱分栏"
            className="grid w-full grid-cols-3 gap-1 rounded-lg bg-muted p-0.5"
          >
            {ANNOTATION_INBOX_SCOPE_TABS.map((tab) => {
              const active = scope === tab.value;
              return (
                <Button
                  key={tab.value}
                  id={`${scopeTabPrefix}-${tab.value}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={bodyPanelId}
                  variant={active ? "secondary" : "ghost"}
                  size="xs"
                  data-testid={`annotation-inbox-scope-${tab.value}`}
                  className={`h-7 text-xs ${
                    active
                      ? "bg-surface text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                  onClick={() => handleScopeChange(tab.value)}
                >
                  {tab.label}
                </Button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="group"
              aria-label="批注状态筛选"
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/40 p-0.5"
            >
              {ANNOTATION_INBOX_STATUS_OPTIONS.map((opt) => {
                const active = status === opt.value;
                return (
                  <Button
                    key={opt.value}
                    type="button"
                    variant={active ? "secondary" : "ghost"}
                    size="xs"
                    aria-pressed={active}
                    data-testid={`annotation-inbox-status-${opt.value}`}
                    className="h-6 px-2 text-[11px]"
                    onClick={() => setStatus(opt.value)}
                  >
                    {opt.label}
                  </Button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <Switch
                id={unreadSwitchId}
                size="sm"
                checked={unreadOnly}
                data-testid="annotation-inbox-unread-only"
                onCheckedChange={setUnreadOnly}
              />
              <Label
                htmlFor={unreadSwitchId}
                className="cursor-pointer text-xs text-muted-foreground"
              >
                仅看未读
              </Label>
            </div>
          </div>
        </div>

        {/* Scrollable Content */}
        <div
          id={bodyPanelId}
          role="tabpanel"
          aria-labelledby={`${scopeTabPrefix}-${scope}`}
          className="min-h-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden p-4"
          aria-live="polite"
          data-testid="annotation-inbox-body"
        >
          {actionError && (
            <Alert
              variant="destructive"
              role="alert"
              data-testid="annotation-inbox-action-error"
            >
              <ConsoleIcon name="error" size={15} />
              <AlertDescription className="flex items-start justify-between gap-2 text-xs">
                <span className="min-w-0 flex-1 break-words">
                  {actionError}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="关闭错误提示"
                  onClick={() => setActionError(null)}
                >
                  <ConsoleIcon name="close" size={12} />
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {loading ? (
            <div
              role="status"
              data-testid="annotation-inbox-loading"
              className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 p-4 text-xs text-muted-foreground"
            >
              <ConsoleIcon name="sync" size={14} className="animate-spin" />
              <span>正在加载批注收件箱…</span>
            </div>
          ) : loadError ? (
            <div data-testid="annotation-inbox-error">
              <AsyncState
                variant="compact"
                error={{ message: loadError, err: null }}
                title="无法加载批注收件箱"
                primaryAction={{
                  label: "重试",
                  onClick: () => void loadInbox(false),
                }}
              />
            </div>
          ) : items.length === 0 ? (
            <div
              data-testid="annotation-inbox-empty"
              className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-8 text-center"
            >
              <div className="mx-auto mb-2 flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <ConsoleIcon name="inbox" size={18} />
              </div>
              <p className="text-sm font-medium text-foreground">
                {emptyCopy.title}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {emptyCopy.description}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {items.map((item) => {
                const quoteInfo = formatAnnotationAnchorQuote(item.anchor);
                const isMarking = markingThreadId === item.threadId;

                return (
                  <article
                    key={item.threadId}
                    data-testid={`annotation-inbox-item-${item.threadId}`}
                    data-unread={item.unread ? "true" : "false"}
                    className={`min-w-0 rounded-xl border transition-colors ${
                      item.unread
                        ? "border-primary/40 bg-accent/20"
                        : "border-border bg-card"
                    }`}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid={`annotation-inbox-open-${item.threadId}`}
                      onClick={() => handleOpenItem(item)}
                      className="h-auto w-full flex-col items-stretch gap-2 rounded-xl px-3.5 py-3 text-left font-normal whitespace-normal hover:bg-muted/40"
                    >
                      <div className="flex min-w-0 items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            {item.unread && (
                              <span
                                aria-hidden="true"
                                className="inline-block size-2 shrink-0 rounded-full bg-primary"
                              />
                            )}
                            <span className="truncate font-medium text-secondary-foreground">
                              {item.spaceName}
                            </span>
                            <span aria-hidden="true">/</span>
                            <Badge
                              variant="outline"
                              className="px-1.5 py-0 font-mono text-[10px] leading-4"
                            >
                              {item.locale}
                            </Badge>
                          </div>
                          <div className="truncate text-[13px] font-semibold text-foreground">
                            {item.documentTitle}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {item.unread && (
                            <Badge
                              variant="warning"
                              data-testid={`annotation-inbox-item-unread-${item.threadId}`}
                              className="px-1.5 py-0 text-[10px]"
                            >
                              未读
                              {item.unreadMentionCount > 1
                                ? ` (${item.unreadMentionCount})`
                                : ""}
                            </Badge>
                          )}
                          <StatusBadge
                            tone={
                              item.status === "resolved" ? "success" : "warning"
                            }
                            className="shrink-0"
                          >
                            {item.status === "resolved" ? "已解决" : "未解决"}
                          </StatusBadge>
                        </div>
                      </div>

                      <div className="min-w-0 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1 text-[11px] text-muted-foreground">
                        <span className="mr-1.5 font-medium text-foreground">
                          {quoteInfo.kindLabel}
                        </span>
                        <span className="line-clamp-2 break-words">
                          “{quoteInfo.quote}”
                        </span>
                      </div>

                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                          <span className="truncate font-medium text-foreground">
                            {item.latestCommentAuthor?.displayName ??
                              "已移除成员"}
                          </span>
                          <span className="shrink-0">
                            {formatAnnotationRelativeTime(
                              item.latestActivityAt,
                            )}
                          </span>
                        </div>
                        <p className="line-clamp-2 break-words text-xs leading-relaxed text-secondary-foreground">
                          {item.latestCommentExcerpt}
                        </p>
                      </div>
                    </Button>

                    {item.unread && (
                      <div className="flex items-center justify-end border-t border-border/60 px-3 py-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={isMarking || markingAll}
                          data-testid={`annotation-inbox-mark-read-${item.threadId}`}
                          onClick={() => void handleMarkOneRead(item.threadId)}
                          className="h-6 px-2 text-[11px] text-primary hover:text-primary"
                        >
                          <ConsoleIcon name="check" size={12} />
                          <span>{isMarking ? "标记中…" : "标为已读"}</span>
                        </Button>
                      </div>
                    )}
                  </article>
                );
              })}

              {nextCursor && (
                <div className="pt-1 text-center">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loadingMore}
                    data-testid="annotation-inbox-load-more"
                    onClick={() => void handleLoadMore()}
                    className="w-full"
                  >
                    {loadingMore ? "加载中…" : "加载更多"}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
};
