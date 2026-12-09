import React from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
} from "@docfabric/ui";
import { parseFaqDraftsResultPayload } from "../../services/aiCrossEntityService.ts";
import type { AiJob } from "../../services/aiService.ts";
import { StatusBadge } from "../patterns/index.ts";
import {
  isFaqDraftJobApplied,
  isFaqDraftJobReopenable,
} from "./faqDraftGenerationModel.ts";

export interface FaqAiJobsBannerProps {
  jobs: AiJob[];
  onOpenJob: (job: AiJob) => void;
  /** When hosted inside `ListPage` `ContextBanner`, omit outer card chrome to avoid nested borders. */
  embedded?: boolean;
}

export function hasVisibleFaqAiJobs(jobs: readonly AiJob[]): boolean {
  const faqJobs = jobs.filter((job) => job.jobType === "generate_faq_drafts");
  if (faqJobs.length === 0) return false;
  return (
    faqJobs.some(isFaqDraftJobReopenable) ||
    faqJobs.some((j) => j.status === "queued" || j.status === "running") ||
    faqJobs.some(isFaqDraftJobApplied)
  );
}

/**
 * 展示项目内「文档 → FAQ 草稿」异步任务摘要：
 * - 进行中（queued/running）：可打开查看进度或取消
 * - 已完成且未提交（appliedAt === null）：可重新打开预览与批量提交
 * - 已采纳（appliedAt !== null）：展示「已采纳」标记
 */
export const FaqAiJobsBanner: React.FC<FaqAiJobsBannerProps> = ({
  jobs,
  onOpenJob,
  embedded = false,
}) => {
  const faqJobs = jobs.filter((job) => job.jobType === "generate_faq_drafts");
  if (faqJobs.length === 0) return null;

  const reopenable = faqJobs.filter(isFaqDraftJobReopenable);
  const running = faqJobs.filter(
    (j) => j.status === "queued" || j.status === "running",
  );
  const recentApplied = faqJobs.filter(isFaqDraftJobApplied).slice(0, 3);

  if (
    reopenable.length === 0 &&
    running.length === 0 &&
    recentApplied.length === 0
  ) {
    return null;
  }

  return (
    <div
      className={
        embedded
          ? "w-full space-y-2"
          : "space-y-2 rounded-lg border border-border bg-muted/20 p-3"
      }
      data-testid="faq-ai-jobs-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-foreground">
        <span className="inline-flex items-center gap-1.5">
          <ConsoleIcon name="snippet" size={14} className="text-primary" />
          <span>文档 → FAQ AI 生成任务</span>
        </span>
        <span className="text-[11px] font-normal text-muted-foreground">
          仅生成草稿，人工确认提交后写入 FAQ 工作副本
        </span>
      </div>

      {running.map((job) => (
        <Alert key={job.jobId} variant="info" role="status">
          <ConsoleIcon name="schedule" size={15} />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="min-w-0">
              任务 {job.jobId} 正在后台生成候选 FAQ（进度 {job.progressCurrent}/
              {job.progressTotal || 1}）…
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid={`open-running-faq-job-${job.jobId}`}
              onClick={() => onOpenJob(job)}
            >
              查看进度 / 取消
            </Button>
          </AlertDescription>
        </Alert>
      ))}

      {reopenable.map((job) => {
        const staged = parseFaqDraftsResultPayload(job.resultPayload);
        const count = staged?.items.length ?? 0;
        const locale = staged?.locale ?? "";
        return (
          <div
            key={job.jobId}
            data-testid={`reopenable-faq-job-${job.jobId}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-card px-3 py-2 text-xs"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <StatusBadge tone="info" dot>
                待预览提交
              </StatusBadge>
              <span className="font-medium text-foreground">
                已生成 {count} 条候选 FAQ
              </span>
              {locale && <Badge variant="outline">{locale}</Badge>}
              <span className="text-[11px] text-muted-foreground">
                任务 ID: {job.jobId}
              </span>
            </div>
            <Button
              type="button"
              size="xs"
              data-testid={`reopen-faq-job-${job.jobId}`}
              onClick={() => onOpenJob(job)}
            >
              继续预览并提交
            </Button>
          </div>
        );
      })}

      {recentApplied.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-muted-foreground">
          <span>最近任务：</span>
          {recentApplied.map((job) => (
            <span
              key={job.jobId}
              data-testid={`faq-job-applied-${job.jobId}`}
              className="inline-flex items-center gap-1"
            >
              <span>{job.jobId}</span>
              <StatusBadge tone="success">已采纳</StatusBadge>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
