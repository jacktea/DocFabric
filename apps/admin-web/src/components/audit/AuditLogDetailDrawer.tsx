import React from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@docfabric/ui";
import { CopyableId, StatusBadge } from "../patterns/index.ts";
import {
  AUDIT_CHANGE_LABELS,
  AUDIT_COVERAGE_NOTICE,
  AUDIT_SCOPE_LABELS,
  extractSafeAuditVersions,
  type AuditLogEntry,
} from "../../services/auditLogService.ts";

export interface AuditLogDetailDrawerProps {
  entry: AuditLogEntry | null;
  projectNamesById?: ReadonlyMap<string, string>;
  onClose: () => void;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}

export const AuditLogDetailDrawer: React.FC<AuditLogDetailDrawerProps> = ({
  entry,
  projectNamesById,
  onClose,
}) => {
  const versionItems = entry ? extractSafeAuditVersions(entry.versions) : [];
  const projectLabel = entry?.projectId
    ? projectNamesById?.get(entry.projectId)
      ? `${projectNamesById.get(entry.projectId)} (${entry.projectId})`
      : entry.projectId
    : "—";

  return (
    <Sheet
      open={Boolean(entry)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <SheetContent
        side="right"
        data-testid="audit-log-detail-drawer"
        className="console-palette w-full gap-0 overflow-y-auto p-0 sm:max-w-[480px]"
      >
        <SheetHeader className="border-b border-border bg-muted/40 px-5 py-4">
          <div className="flex items-center gap-2">
            <ConsoleIcon name="history" size={18} className="text-primary" />
            <SheetTitle>审计记录详情</SheetTitle>
          </div>
          <SheetDescription>
            仅展示不可变审计账本中的安全元数据，不包含正文、批注正文或敏感凭据。
          </SheetDescription>
        </SheetHeader>

        {entry && (
          <div className="space-y-5 p-5">
            <dl className="space-y-3 rounded-lg border border-border bg-surface p-4 text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                <dt className="text-xs text-muted-foreground">账本作用域</dt>
                <dd>
                  <StatusBadge
                    tone={entry.scope === "organization" ? "accent" : "info"}
                  >
                    {AUDIT_SCOPE_LABELS[entry.scope]}
                  </StatusBadge>
                </dd>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                <dt className="text-xs text-muted-foreground">操作类型</dt>
                <dd className="flex items-center gap-2">
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                    {entry.operation}
                  </code>
                  {entry.change && (
                    <StatusBadge tone="neutral">
                      {AUDIT_CHANGE_LABELS[entry.change]}
                    </StatusBadge>
                  )}
                </dd>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                <dt className="text-xs text-muted-foreground">发生时间</dt>
                <dd className="text-right text-xs text-foreground tabular-nums">
                  <div>{formatDateTime(entry.occurredAt)}</div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    {entry.occurredAt}
                  </div>
                </dd>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                <dt className="text-xs text-muted-foreground">操作者</dt>
                <dd className="flex flex-col items-end gap-1">
                  <span className="font-medium text-foreground">
                    {entry.actorDisplayName ?? "已移除成员"}
                  </span>
                  <CopyableId
                    value={entry.actorId}
                    label="操作者 ID"
                    truncate={{ head: 10, tail: 6 }}
                  />
                </dd>
              </div>

              {entry.scope === "project" && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                  <dt className="text-xs text-muted-foreground">所属项目</dt>
                  <dd className="max-w-[280px] truncate text-xs text-foreground">
                    {projectLabel}
                  </dd>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                <dt className="text-xs text-muted-foreground">目标对象</dt>
                <dd className="flex flex-col items-end gap-1">
                  <span className="font-mono text-xs text-foreground">
                    {entry.targetKind ?? "—"}
                  </span>
                  {entry.targetId && (
                    <CopyableId
                      value={entry.targetId}
                      label="目标 ID"
                      truncate={{ head: 10, tail: 6 }}
                    />
                  )}
                </dd>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                <dt className="text-xs text-muted-foreground">
                  追踪 ID（mutationId）
                </dt>
                <dd>
                  <CopyableId
                    value={entry.mutationId}
                    label="追踪 ID"
                    truncate={{ head: 12, tail: 6 }}
                  />
                </dd>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="text-xs text-muted-foreground">审计记录 ID</dt>
                <dd>
                  <CopyableId
                    value={entry.id}
                    label="审计记录 ID"
                    truncate={{ head: 10, tail: 6 }}
                  />
                </dd>
              </div>
            </dl>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-foreground">
                安全版本元数据
              </h3>
              {versionItems.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">
                  该操作无附加版本字段。
                </p>
              ) : (
                <dl className="divide-y divide-border/60 rounded-lg border border-border bg-muted/25 px-3.5 py-1 text-xs">
                  {versionItems.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-3 py-2"
                    >
                      <dt className="text-muted-foreground">{item.label}</dt>
                      <dd className="font-mono text-foreground">
                        {item.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>

            <Alert variant="info">
              <ConsoleIcon name="info" size={16} />
              <AlertDescription className="text-xs leading-5">
                {AUDIT_COVERAGE_NOTICE}
              </AlertDescription>
            </Alert>

            <div className="flex justify-end pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onClose}
              >
                关闭
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
};
