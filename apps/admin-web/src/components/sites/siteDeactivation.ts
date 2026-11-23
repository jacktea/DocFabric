import type { Site } from "../../services/siteService.ts";

/**
 * P3-T012（ADR-029）：停用是唯一的线上可访问性开关。
 * 归档不自动停站；servingState 只由显式 deactivateSite 命令改变，
 * 且没有恢复命令——界面必须如实呈现这一单向边界。
 */
export type ServingBadge = { label: string; tone: "serving" | "paused" };

export function servingBadge(site: Pick<Site, "servingState">): ServingBadge {
  // Callers render StatusBadge with `dot`; the label must not repeat the dot.
  return site.servingState === "deactivated"
    ? { label: "已停用 (Deactivated)", tone: "paused" }
    : { label: "已启用 (Serving)", tone: "serving" };
}

export function deactivationRequestEnabled(
  site: Pick<Site, "servingState">,
  canEdit: boolean,
  busy: boolean,
): boolean {
  // 停用一次后不再提供重复入口：无恢复命令，重复请求只会得到既有记录。
  return canEdit && !busy && site.servingState === "serving";
}
