import React, { useEffect, useState } from "react";
import { Badge, ConsoleIcon, Progress } from "@docfabric/ui";
import type { AiJob } from "../../services/aiService.ts";

export interface TranslationProgressCardProps {
  job: AiJob;
  progressLabel: string;
  testId?: string;
  note?: string;
}

function parseCreatedAtMs(createdAt: string): number {
  const parsed = Date.parse(createdAt);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export const TranslationProgressCard: React.FC<
  TranslationProgressCardProps
> = ({ job, progressLabel, testId, note }) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [job.jobId]);

  const total = Math.max(1, job.progressTotal);
  const current = Math.max(0, Math.min(total, job.progressCurrent));
  const progressPct =
    job.progressTotal > 0
      ? Math.min(100, Math.round((current / total) * 100))
      : 0;
  const elapsedSec = Math.max(
    0,
    Math.floor((nowMs - parseCreatedAtMs(job.createdAt)) / 1000),
  );

  let statusHeadline = "任务已入队，等待 Worker 认领…";
  if (job.status === "queued") {
    if (job.attempts > 0 && job.errorMessage) {
      statusHeadline = `上游波动，正在自动重试（第 ${job.attempts + 1}/${job.maxAttempts} 次）…`;
    } else if (elapsedSec >= 15) {
      statusHeadline =
        "仍在排队等待调度（若后台队列繁忙或 Worker 未就绪，可取消后重试）…";
    }
  } else if (job.status === "running") {
    if (current === 0) {
      statusHeadline = `Worker 已接管，正在准备并处理第 1 / ${total} 批…`;
    } else if (current < total) {
      statusHeadline = `正在结构化翻译第 ${current + 1} / ${total} 批…`;
    } else {
      statusHeadline = "正在校验 KDoc 结构并写入译文…";
    }
  }

  return (
    <div
      className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-2.5"
      role="status"
      aria-live="polite"
      data-testid={testId}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <ConsoleIcon
            name="refresh"
            size={14}
            className="animate-spin text-primary"
          />
          <span>{statusHeadline}</span>
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[11px] tabular-nums text-muted-foreground">
            已耗时 {elapsedSec}s
          </span>
          <Badge variant="outline" className="tabular-nums">
            {current} / {total}（{progressPct}%）
          </Badge>
        </div>
      </div>
      {progressPct > 0 ? (
        <Progress value={progressPct} aria-label={progressLabel} />
      ) : (
        <div
          role="progressbar"
          aria-label={progressLabel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuetext={
            job.status === "running"
              ? "Worker 已接管，正在翻译第 1 批"
              : "等待 Worker 调度中"
          }
          className="relative h-2 w-full overflow-hidden rounded-full bg-primary/15"
        >
          <div
            className={
              job.status === "running"
                ? "h-full w-1/3 rounded-full bg-primary/80 animate-pulse"
                : "h-full w-1/5 rounded-full bg-muted-foreground/45 animate-pulse"
            }
          />
        </div>
      )}
      {job.attempts > 0 && job.errorMessage && (
        <p className="text-[11px] text-warning-surface-foreground break-words">
          上次重试原因：{job.errorMessage}
        </p>
      )}
      {note && <p className="text-[11px] text-muted-foreground">{note}</p>}
    </div>
  );
};
