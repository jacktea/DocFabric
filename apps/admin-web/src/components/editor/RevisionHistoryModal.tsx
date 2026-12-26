import React from "react";
import { Button, ConsoleIcon } from "@docfabric/ui";
import {
  AsyncState,
  ModalDialog,
  StatusBadge,
  type StatusTone,
} from "../patterns/index.ts";

export interface RevisionHistoryBadge {
  label: string;
  tone: StatusTone;
  dot?: boolean;
}

export interface RevisionHistoryItem {
  revision: number;
  title?: string | null;
  subtitle: React.ReactNode;
  badges?: RevisionHistoryBadge[];
}

export interface RevisionHistoryModalProps {
  open: boolean;
  title?: string;
  loading?: boolean;
  loadingLabel?: string;
  error?: string;
  onRetry?: () => void;
  items: RevisionHistoryItem[];
  emptyTitle?: string;
  emptyDescription?: string;
  footerNote?: string;
  headerActions?: React.ReactNode;
  onSelectDiff?: (revision: number) => void;
  onSelectFull?: (revision: number) => void;
  onRestoreRevision?: (revision: number) => void;
  canRestore?: boolean;
  canRestoreItem?: (item: RevisionHistoryItem) => boolean;
  restoreDisabledReason?: string;
  restoringRevision?: number | null;
  renderItemActions?: (item: RevisionHistoryItem) => React.ReactNode;
  onClose: () => void;
}

/**
 * Shared immutable revision history dialog for Document, FAQ, Snippet, Board, and File.
 * Opens the full-page review workbench directly in `diff` or `full` view.
 */
export const RevisionHistoryModal: React.FC<RevisionHistoryModalProps> = ({
  open,
  title = "修订历史",
  loading = false,
  loadingLabel = "正在加载修订历史…",
  error,
  onRetry,
  items,
  emptyTitle = "暂无不可变修订",
  emptyDescription = "编辑草稿后点击「提交审核」冻结第一个不可变修订。保存草稿不会生成修订。",
  footerNote = "所有修订均为不可变历史快照；点击「审阅差异」或「查看全文」进入统一全页审阅工作台。",
  headerActions,
  onSelectDiff,
  onSelectFull,
  onRestoreRevision,
  canRestore = true,
  canRestoreItem,
  restoreDisabledReason,
  restoringRevision = null,
  renderItemActions,
  onClose,
}) => {
  if (!open) return null;

  const sortedItems = [...items].sort((a, b) => b.revision - a.revision);

  return (
    <ModalDialog
      label={title}
      title={title}
      layout="panel"
      size="2xl"
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">{footerNote}</span>
          <div className="flex flex-wrap items-center gap-2">
            {headerActions}
            <Button type="button" variant="outline" onClick={onClose}>
              关闭
            </Button>
          </div>
        </div>
      }
    >
      {loading ? (
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel={loadingLabel}
        />
      ) : error ? (
        <AsyncState
          variant="compact"
          error={{ message: error, err: null }}
          title="历史读取失败"
          primaryAction={
            onRetry
              ? {
                  label: "重试",
                  onClick: onRetry,
                }
              : undefined
          }
        />
      ) : sortedItems.length > 0 ? (
        <div className="space-y-2.5">
          {sortedItems.map((item) => {
            const allowRestore =
              canRestore && (canRestoreItem ? canRestoreItem(item) : true);
            return (
              <div
                key={item.revision}
                data-testid={`revision-history-item-${item.revision}`}
                className="rounded-lg border border-border bg-card p-3 text-sm flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 font-semibold text-foreground">
                    <span>修订 #{item.revision}</span>
                    {item.title && (
                      <span className="truncate font-medium">{item.title}</span>
                    )}
                    {item.badges?.map((badge, idx) => (
                      <StatusBadge
                        key={`${badge.label}-${idx}`}
                        tone={badge.tone}
                        dot={badge.dot}
                      >
                        {badge.label}
                      </StatusBadge>
                    ))}
                  </div>
                  <div className="text-xs text-muted-foreground break-words">
                    {item.subtitle}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0">
                  {onSelectDiff && (
                    <Button
                      variant="secondary"
                      size="xs"
                      type="button"
                      data-testid={`revision-history-diff-${item.revision}`}
                      onClick={() => onSelectDiff(item.revision)}
                    >
                      <ConsoleIcon name="compare_arrows" size={13} />
                      <span>审阅差异</span>
                    </Button>
                  )}
                  {onSelectFull && (
                    <Button
                      variant="outline"
                      size="xs"
                      type="button"
                      data-testid={`revision-history-full-${item.revision}`}
                      onClick={() => onSelectFull(item.revision)}
                    >
                      <ConsoleIcon name="visibility" size={13} />
                      <span>查看全文</span>
                    </Button>
                  )}
                  {onRestoreRevision && (
                    <Button
                      variant="outline"
                      size="xs"
                      type="button"
                      data-testid={`revision-history-restore-${item.revision}`}
                      disabled={!allowRestore || restoringRevision !== null}
                      title={
                        !allowRestore
                          ? (restoreDisabledReason ?? "当前状态不可还原为草稿")
                          : `将修订 #${item.revision} 还原为当前草稿`
                      }
                      onClick={() => onRestoreRevision(item.revision)}
                    >
                      <ConsoleIcon name="restore" size={13} />
                      <span>
                        {restoringRevision === item.revision
                          ? "还原中…"
                          : "还原为草稿"}
                      </span>
                    </Button>
                  )}
                  {renderItemActions?.(item)}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <AsyncState
          state="empty"
          variant="compact"
          title={emptyTitle}
          description={emptyDescription}
        />
      )}
    </ModalDialog>
  );
};
