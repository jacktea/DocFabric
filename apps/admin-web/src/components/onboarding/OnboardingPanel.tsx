import { useMemo, useState } from "react";
import { Icon } from "../common/Icon.tsx";
import type { OnboardingStepId } from "../../services/onboardingService.ts";
import {
  ONBOARDING_STEP_IDS,
  type OnboardingAggregate,
  type OnboardingStep,
} from "../../services/onboardingService.ts";

const STATUS_TEXT: Record<OnboardingStep["status"], string> = {
  done: "已完成",
  partial: "进行中",
  pending: "未开始",
  skipped: "已跳过",
  unverifiable: "无法核验",
};

/** 状态视觉：done/partial/unverifiable 用既有图标，pending/skipped 用 CSS 形状。 */
function StatusMark({ status }: { status: OnboardingStep["status"] }) {
  if (status === "done")
    return <Icon name="check_circle" size={16} className="text-emerald-600" />;
  if (status === "partial")
    return <Icon name="sync" size={16} className="text-brand-600" />;
  if (status === "unverifiable")
    return <Icon name="help_outline" size={16} className="text-slate-400" />;
  if (status === "skipped")
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-4 w-4 items-center justify-center rounded-full border-2 border-amber-400"
      >
        <span className="h-0.5 w-2 rotate-[-45deg] bg-amber-400" />
      </span>
    );
  return (
    <span
      aria-hidden="true"
      className="inline-block h-4 w-4 rounded-full border-2 border-slate-300"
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
      if (!firstDoc)
        return {
          label: "创建第一篇文档",
          route: route("documents?create=open"),
        };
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

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-slate-50 overflow-y-auto">
      <div className="p-6 max-w-7xl w-full mx-auto space-y-5">
        <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-slate-500">初次使用示例</p>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              欢迎使用 DocFabric
            </h1>
            <p className="text-xs text-slate-500 mt-1">
              先建立内容，再创建第一个站点。步骤状态按真实资源推导。
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span
              className="text-xs font-medium text-slate-600"
              data-testid="onboarding-progress"
            >
              {progress.doneCount} / {progress.total} 步（{percent}%）
            </span>
            <button
              type="button"
              onClick={onPause}
              data-testid="onboarding-pause"
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              暂停引导
            </button>
          </div>
        </header>

        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={progress.total}
          aria-valuenow={progress.doneCount}
          aria-label={`首次发布任务进度 ${progress.doneCount} / ${progress.total} 步`}
          className="h-1.5 w-full rounded-full bg-slate-200 overflow-hidden"
        >
          <div
            className="h-full rounded-full bg-brand-600 transition-all"
            style={{ width: `${percent}%` }}
          />
        </div>

        {demo && (
          <div className="px-3 py-2 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900">
            演示模式：步骤为固定演示数据；连接 Core API
            后按正式契约从真实资源推导。
          </div>
        )}
        {archived && (
          <div className="px-3 py-2 bg-slate-100 border border-slate-300 rounded-lg text-xs text-slate-700 flex items-start gap-2">
            <Icon name="lock" size={14} className="shrink-0 mt-0.5" />
            <span>
              项目已归档：新建、编辑与新发布构建已冻结；以下状态按真实资源推导，读取保持有效。
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)] gap-4 items-start">
          {/* 左侧步骤清单 */}
          <section
            aria-label="首次发布任务"
            className="bg-white border border-slate-200 rounded-lg p-4 shadow-2xs"
          >
            <h2 className="text-sm font-bold text-slate-800 mb-3">
              首次发布任务
            </h2>
            <ol className="space-y-1.5">
              {steps.map((step, index) => {
                const isCurrent = step.id === selectedId;
                const skippable =
                  (step.status === "pending" || step.status === "partial") &&
                  !archived;
                return (
                  <li key={step.id}>
                    <div
                      className={`rounded-lg border px-3 py-2 ${
                        isCurrent
                          ? "border-brand-300 bg-brand-50/60"
                          : "border-transparent hover:bg-slate-50"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedId(step.id)}
                        data-testid={`onboarding-step-${step.id}`}
                        className="w-full flex items-start gap-2.5 text-left cursor-pointer"
                        aria-current={isCurrent ? "step" : undefined}
                      >
                        <span className="mt-0.5 shrink-0">
                          <StatusMark status={step.status} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs text-slate-400">
                              {index + 1}
                            </span>
                            <span
                              className={`text-sm font-medium ${
                                step.status === "done"
                                  ? "text-emerald-700"
                                  : step.status === "skipped"
                                    ? "text-amber-700"
                                    : step.status === "unverifiable"
                                      ? "text-slate-500"
                                      : "text-slate-800"
                              }`}
                            >
                              {step.label}
                            </span>
                          </span>
                          <span
                            className={`block text-xs mt-0.5 ${
                              step.status === "done"
                                ? "text-emerald-600"
                                : step.status === "skipped"
                                  ? "text-amber-600"
                                  : step.status === "partial"
                                    ? "text-brand-600"
                                    : step.status === "unverifiable"
                                      ? "text-slate-400"
                                      : "text-slate-400"
                            }`}
                          >
                            {STATUS_TEXT[step.status]}
                          </span>
                        </span>
                      </button>
                      {skippable && (
                        <button
                          type="button"
                          onClick={() => onSkip(step.id)}
                          data-testid={`onboarding-skip-${step.id}`}
                          className="ml-9 mt-1 text-[11px] font-medium text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          跳过此步骤
                        </button>
                      )}
                      {step.status === "skipped" && (
                        <button
                          type="button"
                          onClick={() => onUnskip(step.id)}
                          data-testid={`onboarding-unskip-${step.id}`}
                          className="ml-9 mt-1 text-[11px] font-medium text-amber-500 hover:text-amber-700 cursor-pointer"
                        >
                          恢复此步骤
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            <p className="mt-3 text-[11px] leading-relaxed text-slate-400">
              暂停后可从项目总览继续。跳过不代表该步骤已完成。
            </p>
          </section>

          {/* 右侧当前步骤详情 */}
          <section
            aria-label="当前步骤详情"
            className="bg-white border border-slate-200 rounded-lg p-5 shadow-2xs space-y-4"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <StatusMark status={selected.status} />
                {selected.label}
              </h2>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${
                  selected.status === "done"
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : selected.status === "skipped"
                      ? "bg-amber-50 text-amber-700 border-amber-200"
                      : selected.status === "partial"
                        ? "bg-brand-50 text-brand-700 border-brand-200"
                        : "bg-slate-100 text-slate-500 border-slate-200"
                }`}
                data-testid="onboarding-current-status"
              >
                {STATUS_TEXT[selected.status]}
              </span>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed break-all">
              {selected.detail}
            </p>
            {selected.status === "skipped" && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                你已跳过此步骤；跳过不代表已完成，完成后状态不会自动变为已完成。
              </p>
            )}
            {selected.status === "unverifiable" && (
              <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                此状态按当前账号可读取的真实资源推导；需要项目管理员或站点负责人核验与操作。
              </p>
            )}
            {(() => {
              const action = stepAction(selected, aggregate);
              if (!action || selected.status === "done") return null;
              return (
                <button
                  type="button"
                  onClick={() => onNavigate(action.route)}
                  data-testid="onboarding-cta"
                  className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 cursor-pointer disabled:opacity-40"
                >
                  {action.label}
                </button>
              );
            })()}
            <p className="text-[11px] text-slate-400 leading-relaxed border-t border-slate-100 pt-3">
              创建站点不会自动发布。配置来源、导航与主题后，先预览校验，再构建
              Publication 并显式激活；激活结果在站点管理中明确可见。
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}
