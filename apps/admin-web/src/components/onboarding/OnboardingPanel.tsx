import { useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Progress,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { OnboardingStepId } from "../../services/onboardingService.ts";
import {
  ONBOARDING_STEP_IDS,
  type OnboardingAggregate,
  type OnboardingStep,
} from "../../services/onboardingService.ts";
import { PageHeader, PageShell } from "../patterns/PageHeader.tsx";
import { Section } from "../patterns/Section.tsx";
import { StatusBadge, type StatusTone } from "../patterns/StatusBadge.tsx";

const STATUS_TEXT: Record<OnboardingStep["status"], string> = {
  done: "已完成",
  partial: "进行中",
  pending: "未开始",
  skipped: "已跳过",
  unverifiable: "无法核验",
};

const STATUS_TONE: Record<OnboardingStep["status"], StatusTone> = {
  done: "success",
  partial: "accent",
  pending: "neutral",
  skipped: "warning",
  unverifiable: "neutral",
};

/** 状态视觉：done/partial/unverifiable 用统一图标，pending/skipped 用语义形状。 */
function StatusMark({ status }: { status: OnboardingStep["status"] }) {
  if (status === "done")
    return (
      <ConsoleIcon name="check_circle" size={16} className="text-success" />
    );
  if (status === "partial")
    return <ConsoleIcon name="sync" size={16} className="text-primary" />;
  if (status === "unverifiable")
    return (
      <ConsoleIcon
        name="help_outline"
        size={16}
        className="text-muted-foreground"
      />
    );
  if (status === "skipped")
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-4 items-center justify-center rounded-full border-2 border-warning"
      >
        <span className="h-0.5 w-2 -rotate-45 bg-warning" />
      </span>
    );
  return (
    <span
      aria-hidden="true"
      className="inline-block size-4 rounded-full border-2 border-input"
    />
  );
}

interface StepAction {
  label: string;
  route: string;
}

/** 每步的下一步动作（链接到既有功能面，不复制创建表单）。 */
function stepAction(
  step: OnboardingStep,
  aggregate: OnboardingAggregate,
): StepAction | null {
  const route = (path: string) => path;
  const firstDoc = aggregate.base.documents[0];
  const target = aggregate.base.sites[0];
  switch (step.id) {
    case "project":
      return { label: "打开项目设置", route: route("settings") };
    case "space":
      return { label: "前往知识空间", route: route("spaces") };
    case "document":
    case "asset-content":
    case "review":
      if (!firstDoc) {
        const firstSpace = aggregate.base.spaces[0];
        const targetRoute = firstSpace
          ? route(`spaces/${encodeURIComponent(firstSpace.spaceId)}`)
          : route("spaces");
        // 摘要阶段只知文档总数；已有文档时不要误导为"创建第一篇"。
        if ((aggregate.base.documentCount ?? 0) > 0)
          return { label: "前往知识空间", route: targetRoute };
        return {
          label: "前往知识空间创建文档",
          route: targetRoute,
        };
      }
      return {
        label: step.id === "review" ? "打开编辑器提审" : "打开编辑器编写内容",
        route: route(
          `documents?documentId=${encodeURIComponent(firstDoc.documentId)}&locale=${encodeURIComponent(aggregate.base.project.defaultLocale)}`,
        ),
      };
    case "site":
      return { label: "前往发布站点", route: route("sites?create=open") };
    case "sources-navigation":
    case "theme":
    case "preview":
    case "activate": {
      if (!target) return null;
      const tab =
        step.id === "sources-navigation"
          ? "sources"
          : step.id === "theme"
            ? "theme"
            : step.id === "preview"
              ? "preview"
              : "publications";
      return {
        label: `打开「${target.draft.name}」站点管理`,
        route: route(
          `sites?siteId=${encodeURIComponent(target.siteId)}&siteTab=${tab}`,
        ),
      };
    }
    default:
      return null;
  }
}

interface OnboardingPanelProps {
  aggregate: OnboardingAggregate;
  onSkip: (id: OnboardingStepId) => void;
  onUnskip: (id: OnboardingStepId) => void;
  onPause: () => void;
  onNavigate: (route: string) => void;
  /** 归档项目：引导推导照常（读取有效），CTA 由目标面呈现冻结。 */
  archived?: boolean;
  demo?: boolean;
}

export function OnboardingPanel({
  aggregate,
  onSkip,
  onUnskip,
  onPause,
  onNavigate,
  archived = false,
  demo = false,
}: OnboardingPanelProps) {
  const steps = aggregate.steps;
  const { progress } = aggregate;
  const initialCurrent = useMemo(() => {
    const fromProgress = progress.current;
    if (fromProgress) return fromProgress;
    return ONBOARDING_STEP_IDS[0];
  }, [progress.current]);
  const [selectedId, setSelectedId] =
    useState<OnboardingStepId>(initialCurrent);
  const selected = steps.find((s) => s.id === selectedId) ?? steps[0];
  const percent = Math.round((progress.doneCount / progress.total) * 100);
  const action = stepAction(selected, aggregate);

  return (
    <PageShell containerClassName="max-w-7xl space-y-5">
      <PageHeader
        title="欢迎使用 DocFabric"
        description="先建立内容，再创建第一个站点。步骤状态按真实资源推导。"
        meta={<StatusBadge tone="neutral">初次使用示例</StatusBadge>}
        actions={
          <div className="flex items-center gap-3">
            <span
              className="text-xs font-medium tabular-nums text-secondary-foreground"
              data-testid="onboarding-progress"
            >
              {progress.doneCount} / {progress.total} 步（{percent}%）
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onPause}
              data-testid="onboarding-pause"
            >
              暂停引导
            </Button>
          </div>
        }
      />

      <Progress
        value={progress.doneCount}
        max={progress.total}
        aria-label={`首次发布任务进度 ${progress.doneCount} / ${progress.total} 步`}
        className="h-1.5"
      />

      {demo && (
        <Alert variant="warning">
          <ConsoleIcon name="info" size={16} />
          <AlertDescription>
            演示模式：步骤为固定演示数据；真实模式下按正式契约从真实资源推导。
          </AlertDescription>
        </Alert>
      )}

      {archived && (
        <Alert>
          <ConsoleIcon name="lock" size={16} />
          <AlertDescription>
            项目已归档：新建、编辑与新发布构建已冻结；以下状态按真实资源推导，读取保持有效。
          </AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        {/* 左侧步骤清单 */}
        <Section
          title="首次发布任务"
          ariaLabel="首次发布任务"
          footer={
            <p className="text-xs leading-relaxed text-muted-foreground">
              暂停后可从项目总览继续。跳过不代表该步骤已完成。
            </p>
          }
        >
          <ol className="space-y-1.5">
            {steps.map((step, index) => {
              const isCurrent = step.id === selectedId;
              const skippable =
                (step.status === "pending" || step.status === "partial") &&
                !archived;
              return (
                <li key={step.id}>
                  <div
                    className={cn(
                      "rounded-lg border px-3 py-2 transition-colors",
                      isCurrent
                        ? "border-primary/35 bg-accent"
                        : "border-transparent hover:bg-secondary",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedId(step.id)}
                      data-testid={`onboarding-step-${step.id}`}
                      className="flex w-full cursor-pointer items-start gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                      aria-current={isCurrent ? "step" : undefined}
                    >
                      <span className="mt-0.5 shrink-0">
                        <StatusMark status={step.status} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={cn(
                              "text-xs",
                              isCurrent
                                ? "text-secondary-foreground"
                                : "text-muted-foreground",
                            )}
                          >
                            {index + 1}
                          </span>
                          <span
                            className={cn(
                              "text-sm font-medium",
                              step.status === "done"
                                ? "text-success-surface-foreground"
                                : step.status === "skipped"
                                  ? "text-warning-surface-foreground"
                                  : step.status === "unverifiable"
                                    ? "text-secondary-foreground"
                                    : "text-foreground",
                            )}
                          >
                            {step.label}
                          </span>
                        </span>
                        <span
                          className={cn(
                            "mt-0.5 block text-xs",
                            step.status === "done"
                              ? "text-success-surface-foreground"
                              : step.status === "skipped"
                                ? "text-warning-surface-foreground"
                                : step.status === "partial"
                                  ? isCurrent
                                    ? "text-accent-foreground"
                                    : "text-primary"
                                  : isCurrent
                                    ? "text-secondary-foreground"
                                    : "text-muted-foreground",
                          )}
                        >
                          {STATUS_TEXT[step.status]}
                        </span>
                      </span>
                    </button>
                    {skippable && (
                      <Button
                        type="button"
                        variant="link"
                        size="xs"
                        onClick={() => onSkip(step.id)}
                        data-testid={`onboarding-skip-${step.id}`}
                        className="ml-6 mt-1 h-auto px-1 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                      >
                        跳过此步骤
                      </Button>
                    )}
                    {step.status === "skipped" && (
                      <Button
                        type="button"
                        variant="link"
                        size="xs"
                        onClick={() => onUnskip(step.id)}
                        data-testid={`onboarding-unskip-${step.id}`}
                        className="ml-6 mt-1 h-auto px-1 py-0.5 text-xs font-medium text-warning-surface-foreground"
                      >
                        恢复此步骤
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </Section>

        {/* 右侧当前步骤详情 */}
        <Section
          ariaLabel="当前步骤详情"
          title={
            <span className="flex items-center gap-2">
              <StatusMark status={selected.status} />
              <span>{selected.label}</span>
            </span>
          }
          actions={
            <StatusBadge
              tone={STATUS_TONE[selected.status]}
              data-testid="onboarding-current-status"
            >
              {STATUS_TEXT[selected.status]}
            </StatusBadge>
          }
          footer={
            <p className="text-xs leading-relaxed text-muted-foreground">
              创建站点不会自动发布。配置来源、导航与主题后，先预览校验，再构建
              发布版本并显式激活；激活结果在站点管理中明确可见。
            </p>
          }
        >
          <div className="space-y-4">
            <p className="text-sm leading-relaxed break-all text-secondary-foreground">
              {selected.detail}
            </p>

            {selected.status === "skipped" && (
              <Alert variant="warning">
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription>
                  你已跳过此步骤；跳过不代表已完成，完成后状态不会自动变为已完成。
                </AlertDescription>
              </Alert>
            )}

            {selected.status === "unverifiable" && (
              <Alert>
                <ConsoleIcon name="info" size={16} />
                <AlertDescription>
                  此状态按当前账号可读取的真实资源推导；需要项目管理员或站点负责人核验与操作。
                </AlertDescription>
              </Alert>
            )}

            {action && selected.status !== "done" && (
              <Button
                type="button"
                onClick={() => onNavigate(action.route)}
                data-testid="onboarding-cta"
              >
                {action.label}
              </Button>
            )}
          </div>
        </Section>
      </div>
    </PageShell>
  );
}
