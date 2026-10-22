import { Icon } from "./Icon.tsx";
import { viewErrorCopy, type ViewError } from "./listStates.ts";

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
  if (variant === "compact") {
    return (
      <div
        className="flex-1 flex items-center justify-center p-10 bg-slate-50/50"
        role="status"
        aria-label={label}
      >
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <span className="h-4 w-4 rounded-full border-2 border-slate-300 border-t-brand-600 animate-spin" />
          {label}
        </div>
      </div>
    );
  }
  return (
    <div className="flex-1 p-8 bg-slate-50/50" role="status" aria-label={label}>
      <div className="animate-pulse space-y-4 max-w-5xl">
        <div className="h-8 w-64 bg-slate-200 rounded" />
        <div className="h-4 w-96 bg-slate-100 rounded" />
        <div className="h-40 bg-slate-100 rounded-xl" />
      </div>
    </div>
  );
}

export interface ViewErrorStateProps {
  /** 错误整体：由共享组件分流 401/403 拒绝态并如实呈现原始消息。 */
  error: ViewError;
  /** 通用错误的整页标题（拒绝态标题由分流文案决定）。 */
  title?: string;
  onRetry?: () => void;
  retryLabel?: string;
  /** 次级动作（如连接 Core API / 返回列表）。 */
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
  const copy = viewErrorCopy(error.err);
  return (
    <div className="flex-1 p-8 bg-slate-50/50" role="alert">
      <div className="max-w-5xl">
        <div className="flex items-start gap-3">
          <span
            className={`h-10 w-10 shrink-0 rounded-full flex items-center justify-center border ${
              copy.kind === "generic"
                ? "bg-rose-50 border-rose-200 text-rose-600"
                : "bg-slate-100 border-slate-200 text-slate-500"
            }`}
          >
            <Icon
              name={copy.kind === "auth_required" ? "lock" : "error"}
              size={20}
            />
          </span>
          <div>
            <h1 className="text-lg font-semibold text-slate-800">
              {copy.kind === "generic" ? title : copy.title}
            </h1>
            <p className="text-sm text-slate-500 mt-1">{error.message}</p>
            {copy.note && (
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                {copy.note}
              </p>
            )}
            {(onRetry || secondary) && (
              <div className="flex gap-2 mt-4">
                {onRetry && (
                  <button
                    className="px-3 py-2 bg-brand-600 text-white rounded-lg text-xs font-medium"
                    onClick={onRetry}
                  >
                    {retryLabel}
                  </button>
                )}
                {secondary && (
                  <button
                    className="px-3 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
                    onClick={secondary.onClick}
                  >
                    {secondary.label}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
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
    <div className="p-12 text-center" role="status">
      <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400 mb-3">
        <Icon name={icon} size={22} />
      </div>
      <p className="text-sm font-medium text-slate-600">{title}</p>
      {hint && (
        <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto leading-relaxed">
          {hint}
        </p>
      )}
      {primary && (
        <button
          className="mt-4 px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-semibold shadow-sm transition-colors"
          onClick={primary.onClick}
        >
          {primary.label}
        </button>
      )}
    </div>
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
    <div className="p-12 text-center" role="status">
      <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400 mb-3">
        <Icon name="search_off" size={22} />
      </div>
      <p className="text-sm font-medium text-slate-600">{title}</p>
      {hint && <p className="text-xs text-slate-400 mt-1">{hint}</p>}
      {onReset && (
        <button
          className="mt-4 px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50"
          onClick={onReset}
        >
          {resetLabel}
        </button>
      )}
    </div>
  );
}
