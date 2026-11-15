import type {
  CoreApiDefinitionStats,
  CoreApiDefinitionValidation,
  ApiDefinitionValidationState,
} from "../../services/apiDefinitionService.ts";
import {
  formatDelta,
  lifecycleLabel,
  validationLabel,
} from "./apiDefinitionList.ts";

/** 验证状态 chip：仅表达预解析结果，不表达“已发布/已索引”。 */
export function ValidationChip({
  state,
  validation,
}: {
  state: ApiDefinitionValidationState;
  validation?: CoreApiDefinitionValidation | null;
}) {
  const styles: Record<ApiDefinitionValidationState, string> = {
    valid:
      "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]",
    warning: "bg-amber-50 text-amber-700 border-amber-200",
    invalid: "bg-rose-50 text-rose-700 border-rose-200",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${styles[state]}`}
      title="预解析结果；不代表已发布或已索引"
    >
      ● {validationLabel(state)}
      {validation && (
        <span className="text-[9px] opacity-80">
          · {validation.errorCount}E/{validation.warningCount}W
        </span>
      )}
    </span>
  );
}

export function LifecycleChip({
  lifecycle,
}: {
  lifecycle: "active" | "archived";
}) {
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${
        lifecycle === "active"
          ? "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]"
          : "bg-[var(--console-sidebar)] text-[var(--console-muted)] border-[var(--console-line)]"
      }`}
    >
      {lifecycleLabel(lifecycle)}
    </span>
  );
}

export function StatsLine({ stats }: { stats: CoreApiDefinitionStats }) {
  return (
    <span className="text-[var(--console-muted)]">
      {stats.operations} 接口 · {stats.tags} 标签 · {stats.schemas} 模型
    </span>
  );
}

export function StatsDeltaLine({ stats }: { stats: CoreApiDefinitionStats }) {
  return (
    <span className="font-mono text-[var(--console-muted)]">
      {formatDelta(stats.operations)} 接口 · {formatDelta(stats.tags)} 标签 ·{" "}
      {formatDelta(stats.schemas)} 模型
    </span>
  );
}
