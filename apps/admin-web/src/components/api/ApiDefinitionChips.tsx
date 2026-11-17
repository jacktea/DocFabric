import { StatusBadge } from "../patterns/StatusBadge.tsx";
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

const VALIDATION_TONE: Record<
  ApiDefinitionValidationState,
  "success" | "warning" | "danger"
> = {
  valid: "success",
  warning: "warning",
  invalid: "danger",
};

/** 验证状态 chip：仅表达预解析结果，不表达“已发布/已索引”。 */
export function ValidationChip({
  state,
  validation,
}: {
  state: ApiDefinitionValidationState;
  validation?: CoreApiDefinitionValidation | null;
}) {
  return (
    <StatusBadge
      tone={VALIDATION_TONE[state]}
      dot
      className="text-[10px]"
      title="预解析结果；不代表已发布或已索引"
    >
      {validationLabel(state)}
      {validation && (
        <span>
          · {validation.errorCount}E/{validation.warningCount}W
        </span>
      )}
    </StatusBadge>
  );
}

export function LifecycleChip({
  lifecycle,
}: {
  lifecycle: "active" | "archived";
}) {
  return (
    <StatusBadge
      tone={lifecycle === "active" ? "accent" : "neutral"}
      className="text-[10px]"
    >
      {lifecycleLabel(lifecycle)}
    </StatusBadge>
  );
}

export function StatsLine({ stats }: { stats: CoreApiDefinitionStats }) {
  return (
    <span className="text-muted-foreground">
      {stats.operations} 接口 · {stats.tags} 标签 · {stats.schemas} 模型
    </span>
  );
}

export function StatsDeltaLine({ stats }: { stats: CoreApiDefinitionStats }) {
  return (
    <span className="font-mono text-muted-foreground">
      {formatDelta(stats.operations)} 接口 · {formatDelta(stats.tags)} 标签 ·{" "}
      {formatDelta(stats.schemas)} 模型
    </span>
  );
}
