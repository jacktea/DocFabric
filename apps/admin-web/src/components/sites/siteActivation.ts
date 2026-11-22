import type { PublicationSnapshotDetail } from "../../services/siteService.ts";
export const ACTIVATION_WARNINGS: Record<string, string> = {
  hidden_content: "内容隐藏",
  locale_fallback: "语言回退",
  archived_sources: "归档来源排除",
  navigation_dropped: "导航页面排除",
  document_link_text_only: "文档链接降级为文字",
  anchor_missing: "页内锚点缺失",
  excerpt_outside_sources: "摘录来自来源之外",
  excerpt_scope_restricted: "摘录受权限范围限制",
  excerpt_unavailable: "摘录不可用",
  excerpt_binding_unsupported: "摘录含绑定型内容",
  excerpt_audience_risk: "摘录受众风险",
};
function stable(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ":" + stable(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value) ?? "null";
}
/** Compare frozen content, including same-count changes and full theme tokens. */
export function activationChanges(
  current: PublicationSnapshotDetail | null,
  target: PublicationSnapshotDetail,
): string[] {
  if (!current) return ["首次激活：完整候选成为线上基线"];
  const fields: [string, string][] = [
    ["site", "站点配置"],
    ["locales", "语言配置"],
    ["productVersion", "产品版本上下文"],
    ["navigation", "导航"],
    ["documents", "文档固定修订与正文"],
    ["snippets", "固定片段"],
    ["assets", "固定素材版本"],
    ["excerpts", "冻结段落摘录"],
    ["resolution", "解析与告警记录"],
  ];
  const changed = fields
    .filter(
      ([key]) => stable(current.manifest[key]) !== stable(target.manifest[key]),
    )
    .map(([, label]) => label);
  if (stable(current.effectiveTheme) !== stable(target.effectiveTheme))
    changed.push("完整主题");
  return changed;
}
