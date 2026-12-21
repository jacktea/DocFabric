import React from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConsoleIcon,
} from "@docfabric/ui";
import {
  CopyableId,
  HelpTip,
  ModalDialog,
  StatusBadge,
} from "../patterns/index.ts";
import {
  OUTBOX_DLQ_STATE_LABELS,
  describeNonReplayableReason,
  type OutboxDlqEvent,
} from "../../services/outboxDlqService.ts";

export interface OutboxDlqDetailDialogProps {
  event: OutboxDlqEvent | null;
  projectNamesById?: ReadonlyMap<string, string>;
  onClose: () => void;
  onRequestDiscard?: (event: OutboxDlqEvent) => void;
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}

export const OutboxDlqDetailDialog: React.FC<OutboxDlqDetailDialogProps> = ({
  event,
  projectNamesById,
  onClose,
  onRequestDiscard,
}) => {
  if (!event) return null;
  const nonReplayGuide = !event.replayable
    ? describeNonReplayableReason(event.nonReplayableReason)
    : null;
  const projectLabel = projectNamesById?.get(event.projectId)
    ? `${projectNamesById.get(event.projectId)} (${event.projectId})`
    : event.projectId;

  return (
    <ModalDialog
      layout="panel"
      size="lg"
      label="死信事件详情"
      title="后台死信事件详情"
      titleAction={
        <HelpTip
          side="bottom"
          content="仅展示脱敏错误摘要与安全事件元数据，不显示原始载荷、SQL、对象键或密钥。"
        />
      }
      onClose={onClose}
      footer={
        <>
          {event.state === "dead" && onRequestDiscard && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                onClose();
                onRequestDiscard(event);
              }}
            >
              显式核销
            </Button>
          )}
          <Button type="button" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="outbox-dlq-detail-dialog">
        <dl className="grid grid-cols-1 gap-2.5 rounded-lg border border-border bg-muted/25 p-3.5 text-xs sm:grid-cols-2">
          <div className="space-y-1">
            <dt className="text-muted-foreground">事件 ID</dt>
            <dd>
              <CopyableId
                value={event.eventId}
                label="事件 ID"
                truncate={{ head: 10, tail: 6 }}
              />
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-muted-foreground">状态</dt>
            <dd className="flex items-center gap-2">
              <StatusBadge
                tone={event.state === "dead" ? "danger" : "neutral"}
                dot
              >
                {OUTBOX_DLQ_STATE_LABELS[event.state]}
              </StatusBadge>
              <StatusBadge tone={event.replayable ? "success" : "warning"}>
                {event.replayable ? "允许重放" : "禁止原地重放"}
              </StatusBadge>
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-muted-foreground">事件类型</dt>
            <dd>
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
                {event.eventType}
              </code>
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-muted-foreground">所属项目</dt>
            <dd className="truncate text-foreground">{projectLabel}</dd>
          </div>
          <div className="space-y-1">
            <dt className="text-muted-foreground">聚合 ID</dt>
            <dd>
              <CopyableId
                value={event.aggregateId}
                label="聚合 ID"
                truncate={{ head: 10, tail: 6 }}
              />
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-muted-foreground">尝试 / 重放次数</dt>
            <dd className="tabular-nums text-foreground">
              尝试 {event.attempts} 次 · 已重放 {event.replayCount} 次
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-muted-foreground">发生时间</dt>
            <dd className="tabular-nums text-foreground">
              {formatDateTime(event.occurredAt)}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-muted-foreground">最近重放时间</dt>
            <dd className="tabular-nums text-foreground">
              {formatDateTime(event.lastReplayedAt)}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-muted-foreground">最近重放操作者</dt>
            <dd className="text-foreground">
              {event.replayCount > 0 || event.lastReplayedAt !== null ? (
                event.lastReplayedByUserId ? (
                  <CopyableId
                    value={event.lastReplayedByUserId}
                    label="最近重放操作者 ID"
                    truncate={{ head: 10, tail: 6 }}
                  />
                ) : (
                  <span
                    className="text-muted-foreground"
                    data-testid="outbox-last-replayed-by-removed"
                  >
                    已移除成员
                  </span>
                )
              ) : (
                "—"
              )}
            </dd>
          </div>
          {(event.targetKind || event.operation) && (
            <div className="space-y-1 sm:col-span-2">
              <dt className="text-muted-foreground">安全目标元数据</dt>
              <dd className="flex flex-wrap items-center gap-2">
                {event.targetKind && (
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
                    {event.targetKind}
                  </code>
                )}
                {event.targetId && (
                  <CopyableId
                    value={event.targetId}
                    label="目标 ID"
                    truncate={{ head: 10, tail: 4 }}
                  />
                )}
                {event.operation && (
                  <span className="text-muted-foreground">
                    操作：{event.operation}
                  </span>
                )}
              </dd>
            </div>
          )}
        </dl>

        {nonReplayGuide && (
          <Alert variant="warning">
            <ConsoleIcon name="block" size={16} />
            <AlertTitle>{nonReplayGuide.label}</AlertTitle>
            <AlertDescription className="space-y-1 text-xs leading-5">
              <p>{nonReplayGuide.reason}</p>
              <p className="font-medium text-foreground">
                建议处置：{nonReplayGuide.guidance}
              </p>
            </AlertDescription>
          </Alert>
        )}

        {event.state === "discarded" && (
          <Alert variant="info">
            <ConsoleIcon name="info" size={16} />
            <AlertTitle>已核销记录</AlertTitle>
            <AlertDescription className="space-y-1 text-xs leading-5">
              <p>核销时间：{formatDateTime(event.discardedAt)}</p>
              <p>
                核销操作者：
                {event.discardedByUserId ? (
                  <code className="font-mono text-foreground">
                    {event.discardedByUserId}
                  </code>
                ) : (
                  <span data-testid="outbox-discarded-by-removed">
                    已移除成员
                  </span>
                )}
              </p>
              <p>核销原因：{event.discardReason ?? "—"}</p>
            </AlertDescription>
          </Alert>
        )}

        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold text-foreground">
            脱敏错误摘要
          </h3>
          <pre className="max-h-48 overflow-y-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-words text-foreground">
            {event.lastError?.trim() || "（无错误详情记录）"}
          </pre>
        </div>
      </div>
    </ModalDialog>
  );
};
