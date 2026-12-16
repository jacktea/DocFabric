import { useCallback, useEffect, useState } from "react";
import {
  Button,
  ConsoleIcon,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@docfabric/ui";
import type { AiService, AiUsageSummary } from "../../services/aiService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { AsyncState, Section, StatusBadge } from "../patterns/index.ts";

const countFmt = new Intl.NumberFormat("zh-CN");

export interface AiUsageSummaryCardProps {
  scope: "organization" | "project";
  targetId: string;
  canRead: boolean;
  service?: AiService;
}

export function AiUsageSummaryCard({
  scope,
  targetId,
  canRead,
  service: injectedService,
}: AiUsageSummaryCardProps) {
  const services = useConsoleServices();
  const service = injectedService ?? services.ai;
  const [usage, setUsage] = useState<AiUsageSummary | null>(null);
  const [loading, setLoading] = useState(canRead);
  const [error, setError] = useState<ViewError | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canRead || !targetId) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res =
          scope === "organization"
            ? await service.getOrganizationAiUsage(targetId, undefined, signal)
            : await service.getProjectAiUsage(targetId, undefined, signal);
        if (!signal?.aborted) setUsage(res);
      } catch (err) {
        if (!signal?.aborted) setError(viewErrorFrom(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [canRead, targetId, scope, service],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!canRead) return null;

  return (
    <Section
      id={`${scope}-ai-usage-heading`}
      title="AI 用量统计"
      description="仅记录调用次数、Token 与耗时元数据，严格不落盘正文或提示词（保留 90 天）。"
      actions={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void load()}
        >
          <ConsoleIcon name="refresh" size={14} />
          刷新统计
        </Button>
      }
    >
      {loading ? (
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel="正在加载 AI 用量统计…"
        />
      ) : error ? (
        <AsyncState
          state="error"
          variant="compact"
          error={error}
          title="无法加载 AI 用量统计"
          primaryAction={{ label: "重试", onClick: () => void load() }}
        />
      ) : !usage ? null : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              统计区间：{usage.startDate} 至 {usage.endDate}（{usage.timeZone}）
            </span>
            <StatusBadge tone="neutral">
              保留期 {usage.retentionDays} 天 · 零正文
            </StatusBadge>
          </div>

          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="min-w-0 rounded-lg border border-border bg-muted/20 p-4">
              <dt className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>总调用次数</span>
                <ConsoleIcon name="insights" size={15} />
              </dt>
              <dd className="mt-2 text-2xl font-semibold tabular-nums">
                {countFmt.format(usage.totals.requests)}
              </dd>
              <dd className="mt-1 text-xs text-muted-foreground">
                成功 {countFmt.format(usage.totals.succeededRequests)} · 失败{" "}
                {countFmt.format(usage.totals.failedRequests)}
              </dd>
            </div>
            <div className="min-w-0 rounded-lg border border-border bg-muted/20 p-4">
              <dt className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>总 Token 消耗</span>
                <ConsoleIcon name="bolt" size={15} />
              </dt>
              <dd className="mt-2 text-2xl font-semibold tabular-nums">
                {countFmt.format(usage.totals.totalTokens)}
              </dd>
              <dd className="mt-1 text-xs text-muted-foreground">
                输入 {countFmt.format(usage.totals.promptTokens)} · 输出{" "}
                {countFmt.format(usage.totals.completionTokens)}
              </dd>
            </div>
            <div className="min-w-0 rounded-lg border border-border bg-muted/20 p-4">
              <dt className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>平均耗时</span>
                <ConsoleIcon name="schedule" size={15} />
              </dt>
              <dd className="mt-2 text-2xl font-semibold tabular-nums">
                {usage.totals.avgLatencyMs !== null
                  ? `${countFmt.format(usage.totals.avgLatencyMs)} ms`
                  : "—"}
              </dd>
              <dd className="mt-1 text-xs text-muted-foreground">
                窗口内平均请求延迟
              </dd>
            </div>
            <div className="min-w-0 rounded-lg border border-border bg-muted/20 p-4">
              <dt className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>功能 / 模型覆盖</span>
                <ConsoleIcon name="snippet" size={15} />
              </dt>
              <dd className="mt-2 text-2xl font-semibold tabular-nums">
                {usage.byFeature.length} / {usage.byModel.length}
              </dd>
              <dd className="mt-1 text-xs text-muted-foreground">
                活跃功能数 / 模型数
              </dd>
            </div>
          </dl>

          {usage.totals.requests === 0 ? (
            <AsyncState
              state="empty"
              variant="compact"
              icon="snippet"
              title="暂无 AI 调用记录"
              description="当组织或项目开启 AI 能力并产生调用后，此处将按功能与模型汇总 Token 与请求次数。"
            />
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="min-w-0 overflow-x-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>功能</TableHead>
                      <TableHead className="text-right">请求</TableHead>
                      <TableHead className="text-right">Token</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {usage.byFeature.map((row) => (
                      <TableRow key={row.feature}>
                        <TableCell className="font-mono text-xs">
                          {row.feature}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {countFmt.format(row.requests)}
                          {row.failedRequests > 0 && (
                            <span className="ml-1 text-destructive-surface-foreground">
                              ({row.failedRequests} 失败)
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {countFmt.format(row.totalTokens)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="min-w-0 overflow-x-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>模型</TableHead>
                      <TableHead className="text-right">请求</TableHead>
                      <TableHead className="text-right">Token</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {usage.byModel.map((row) => (
                      <TableRow key={row.model}>
                        <TableCell className="font-mono text-xs">
                          {row.model}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {countFmt.format(row.requests)}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {countFmt.format(row.totalTokens)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
