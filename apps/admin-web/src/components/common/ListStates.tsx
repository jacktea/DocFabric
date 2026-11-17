import { AsyncState } from "../patterns/AsyncState.tsx";
import type { ViewError } from "./listStates.ts";

/**
 * @deprecated Legacy list-state compatibility adapter (P2-T056 -> P2-T066).
 * Delegates directly to `components/patterns/AsyncState.tsx`.
 */

/**
 * 加载骨架（原型 C 状态 3）。page 为整页骨架，compact 为区块居中指示。
 * 互斥呈现：加载期间不渲染空态/错误态。
 */
export function ViewSkeleton({
  label,
  variant = "page",
}: {
  label: string;
  variant?: "page" | "compact";
}) {
  return <AsyncState state="loading" variant={variant} loadingLabel={label} />;
}

export interface ViewErrorStateProps {
  /** 错误整体：由共享组件分流 401/403 拒绝态并如实呈现原始消息。 */
  error: ViewError;
  /** 通用错误的整页标题（拒绝态标题由分流文案决定）。 */
  title?: string;
  onRetry?: () => void;
  retryLabel?: string;
  /** 次级动作（如重新登录 / 返回列表）。 */
  secondary?: { label: string; onClick: () => void };
}

/**
 * 整页错误（原型 C 状态 4 + E 拒绝态）：role="alert"，重试为主按钮；
 * 401/403 时按安全语义呈现，不泄露资源路径/名称/计数。
 */
export function ViewErrorState({
  error,
  title = "加载失败",
  onRetry,
  retryLabel = "重试加载",
  secondary,
}: ViewErrorStateProps) {
  return (
    <AsyncState
      state="error"
      variant="page"
      error={error}
      title={title}
      primaryAction={
        onRetry ? { label: retryLabel, onClick: onRetry } : undefined
      }
      secondaryAction={secondary}
    />
  );
}

/** 首次空数据（原型 C 状态 1）：引导 + 主 CTA。与筛选无结果互斥。 */
export function ViewEmptyState({
  icon = "folder_open",
  title,
  hint,
  primary,
}: {
  icon?: string;
  title: string;
  hint?: string;
  primary?: { label: string; onClick: () => void };
}) {
  return (
    <AsyncState
      state="empty"
      variant="compact"
      icon={icon}
      title={title}
      description={hint}
      primaryAction={primary}
    />
  );
}

/** 筛选无结果（原型 C 状态 2）：清除筛选条件。与首次空数据互斥。 */
export function ViewNoResults({
  title = "未找到匹配的结果",
  hint = "请调整搜索关键字或筛选条件后重试。",
  onReset,
  resetLabel = "清除筛选条件",
}: {
  title?: string;
  hint?: string;
  onReset?: () => void;
  resetLabel?: string;
}) {
  return (
    <AsyncState
      state="no-results"
      variant="compact"
      title={title}
      description={hint}
      primaryAction={
        onReset ? { label: resetLabel, onClick: onReset } : undefined
      }
    />
  );
}
