import React from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
} from "@docfabric/ui";
import { parseApiGuideResultPayload } from "../../services/aiCrossEntityService.ts";
import type { AiJob } from "../../services/aiService.ts";
import { StatusBadge } from "../patterns/index.ts";
import {
  isApiGuideJobApplied,
  isApiGuideJobReopenable,
} from "./apiGuideGenerationModel.ts";

export interface ApiGuideAiJobsBannerProps {
  jobs: AiJob[];
  apiDefinitionId?: string;
  onOpenJob: (job: AiJob) => void;
}

/**
 * 展示「OpenAPI → 入门指南」异步任务摘要：
 * - 进行中（queued/running）：可打开查看进度或取消
 * - 已完成且未提交（appliedAt === null）：可重新打开预览与新建文档草稿
 * - 已采纳（appliedAt !== null）：展示「已采纳」标记
 */
export const ApiGuideAiJobsBanner: React.FC<ApiGuideAiJobsBannerProps> = ({
  jobs,
  apiDefinitionId,
  onOpenJob,
}) => {
  const guideJobs = jobs.filter(
    (job) =>
      job.jobType === "generate_api_guide" &&
      (!apiDefinitionId || job.targetId === apiDefinitionId),
  );
  if (guideJobs.length === 0) return null;

  const reopenable = guideJobs.filter(isApiGuideJobReopenable);
  const running = guideJobs.filter(
    (j) => j.status === "queued" || j.status === "running",
  );
  const recentApplied = guideJobs.filter(isApiGuideJobApplied).slice(0, 3);

  if (
    reopenable.length === 0 &&
    running.length === 0 &&
    recentApplied.length === 0
  ) {
    return null;
  }

  return (
    <div
      className="space-y-2 rounded-lg border border-border bg-muted/20 p-3"
      data-testid="api-guide-ai-jobs-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-foreground">
        <span className="inline-flex items-center gap-1.5">
          <ConsoleIcon name="api" size={14} className="text-primary" />
          <span>OpenAPI → 入门指南 AI 生成任务</span>
        </span>
        <span className="text-[11px] font-normal text-muted-foreground">
          仅新建文档草稿，不覆盖已有文档或自动发布
        </span>
      </div>

      {running.map((job) => (
        <Alert key={job.jobId} variant="info" role="status">
          <ConsoleIcon name="schedule" size={15} />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="min-w-0">
              任务 {job.jobId} 正在后台生成入门指南（进度 {job.progressCurrent}/
              {job.progressTotal || 1}）…
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid={`open-running-guide-job-${job.jobId}`}
              onClick={() => onOpenJob(job)}
            >
              查看进度 / 取消
            </Button>
          </AlertDescription>
        </Alert>
      ))}

      {reopenable.map((job) => {
        const staged = parseApiGuideResultPayload(job.resultPayload);
        const title = staged?.title ?? "API 入门指南草稿";
        const locale = staged?.locale ?? "";
        const revision = staged?.sourceRevision;
        return (
          <div
            key={job.jobId}
            data-testid={`reopenable-guide-job-${job.jobId}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-card px-3 py-2 text-xs"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <StatusBadge tone="info" dot>
                待预览提交
              </StatusBadge>
              <span className="font-medium text-foreground [overflow-wrap:anywhere]">
                {title}
              </span>
              {revision ? (
                <Badge variant="outline" className="font-mono">
                  修订 #{revision}
                </Badge>
              ) : null}
              {locale && <Badge variant="outline">{locale}</Badge>}
              <span className="text-[11px] text-muted-foreground">
                任务 ID: {job.jobId}
              </span>
            </div>
            <Button
              type="button"
              size="xs"
              data-testid={`reopen-guide-job-${job.jobId}`}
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
              data-testid={`guide-job-applied-${job.jobId}`}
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
