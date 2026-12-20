import type {
  CreateDocumentTemplateInput,
  DocumentTemplate,
  DocumentTemplateCategory,
  DocumentTemplateSource,
  DocumentTemplateSummary,
  DocumentTemplateWarning,
} from "../../services/documentTemplateService.ts";
import type { SpaceItem } from "../../types.ts";

export const TEMPLATE_CATEGORY_LABELS: Record<
  DocumentTemplateCategory,
  string
> = {
  prd: "PRD",
  sop: "SOP",
  postmortem: "故障复盘",
  release_notes: "Release Notes",
  custom: "自定义",
};

export const TEMPLATE_SOURCE_LABELS: Record<DocumentTemplateSource, string> = {
  builtin: "内置模板",
  project: "项目模板",
  space: "空间模板",
};

export const TEMPLATE_CATEGORY_OPTIONS: Array<{
  value: DocumentTemplateCategory;
  label: string;
}> = (Object.keys(TEMPLATE_CATEGORY_LABELS) as DocumentTemplateCategory[]).map(
  (value) => ({ value, label: TEMPLATE_CATEGORY_LABELS[value] }),
);

export function templateCategoryLabel(
  category: DocumentTemplateCategory,
): string {
  return TEMPLATE_CATEGORY_LABELS[category] ?? category;
}

export function templateSourceLabel(source: DocumentTemplateSource): string {
  return TEMPLATE_SOURCE_LABELS[source] ?? source;
}

export function templateScopeLabel(
  template: Pick<DocumentTemplateSummary, "source" | "spaceId">,
  spaces: readonly SpaceItem[],
): string {
  if (template.source === "builtin") return "内置只读";
  if (!template.spaceId) return "项目共享";
  const space = spaces.find((item) => item.id === template.spaceId);
  return `知识空间 · ${space?.name ?? template.spaceId}`;
}

export interface TemplateWriteContext {
  projectArchived: boolean;
  projectRole?: string;
  spaces: readonly SpaceItem[];
  demo: boolean;
}

export function spaceCanWriteTemplate(
  space: SpaceItem,
  ctx: Pick<TemplateWriteContext, "demo">,
): boolean {
  if (space.lifecycle !== "active") return false;
  if (ctx.demo) return true;
  return space.role === "administrator" || space.role === "editor";
}

export function projectCanWriteTemplate(ctx: TemplateWriteContext): boolean {
  if (ctx.projectArchived) return false;
  if (ctx.demo) return true;
  return ctx.projectRole === "administrator" || ctx.projectRole === "editor";
}

export function templateReadOnlyReason(
  template: Pick<DocumentTemplateSummary, "source" | "spaceId">,
  ctx: TemplateWriteContext,
): string | null {
  if (template.source === "builtin") {
    return "内置模板只读，可克隆为自定义模板后编辑或删除。";
  }
  if (ctx.projectArchived) {
    return "项目已归档，模板只读。";
  }
  if (template.source === "space") {
    const space = ctx.spaces.find((item) => item.id === template.spaceId);
    if (!space) return "所属知识空间不可见或已移除，模板只读。";
    if (space.lifecycle === "archived") {
      return "所属知识空间已归档，模板只读。";
    }
    if (!spaceCanWriteTemplate(space, ctx)) {
      return "当前账号在该知识空间没有编辑权限，模板只读。";
    }
    return null;
  }
  if (!projectCanWriteTemplate(ctx)) {
    return "当前账号没有项目编辑权限，模板只读。";
  }
  return null;
}

export function writableTemplateSpaces(ctx: TemplateWriteContext): SpaceItem[] {
  if (ctx.projectArchived) return [];
  return ctx.spaces.filter((space) => spaceCanWriteTemplate(space, ctx));
}

export function templateCanCreateInScope(ctx: TemplateWriteContext): boolean {
  return projectCanWriteTemplate(ctx) || writableTemplateSpaces(ctx).length > 0;
}

export function templateCreateReadOnlyReason(
  ctx: TemplateWriteContext,
): string | null {
  if (ctx.projectArchived) return "项目已归档，无法创建或导入模板。";
  if (!templateCanCreateInScope(ctx)) {
    return "当前账号没有可写入的模板作用域（需要项目或知识空间编辑权限）。";
  }
  return null;
}

export function templateScopeOptions(
  ctx: TemplateWriteContext,
): Array<{ value: string; label: string }> {
  const options: Array<{ value: string; label: string }> = [];
  if (projectCanWriteTemplate(ctx)) {
    options.push({ value: "", label: "项目共享模板" });
  }
  for (const space of writableTemplateSpaces(ctx)) {
    options.push({ value: space.id, label: `空间模板 · ${space.name}` });
  }
  return options;
}

export function buildCloneTemplateInput(
  template: Pick<
    DocumentTemplate,
    | "name"
    | "description"
    | "category"
    | "locale"
    | "defaultAudience"
    | "titlePattern"
    | "body"
    | "spaceId"
  >,
  targetSpaceId?: string | null,
): CreateDocumentTemplateInput {
  const suffix = "（副本）";
  const base =
    template.name.length + suffix.length > 120
      ? template.name.slice(0, 120 - suffix.length)
      : template.name;
  return {
    ...(targetSpaceId !== undefined
      ? { spaceId: targetSpaceId }
      : template.spaceId
        ? { spaceId: template.spaceId }
        : {}),
    name: `${base}${suffix}`,
    description: template.description,
    category: template.category,
    locale: template.locale,
    defaultAudience: template.defaultAudience,
    titlePattern: template.titlePattern,
    body: structuredClone(template.body),
  };
}

export function titlePatternPreview(
  pattern: string | undefined,
  title: string,
): string {
  const trimmed = pattern?.trim() ?? "";
  if (!trimmed) return title;
  if (trimmed.includes("{title}")) {
    return trimmed.replaceAll("{title}", title || "文档标题");
  }
  return `${trimmed}${title ? ` ${title}` : ""}`.trim();
}

export function applicableTemplateLocales(
  documents: readonly { locales: readonly string[] }[],
  defaultLocale?: string | null,
): string[] {
  const seen = new Set<string>();
  if (defaultLocale) seen.add(defaultLocale);
  for (const doc of documents) {
    for (const locale of doc.locales) seen.add(locale);
  }
  if (seen.size === 0) seen.add("zh-CN");
  return [...seen];
}

export function templateWarningsSummary(
  warnings: readonly DocumentTemplateWarning[] | undefined,
): string[] {
  return (warnings ?? []).map((warning) => {
    switch (warning.code) {
      case "document_link_unavailable":
        return "部分跨文档引用不可用或无权访问，已降级为纯文本。";
      case "missing_snippet_inlined":
        return "缺失的复用内容片段已展开为普通正文块。";
      case "template_meta_fallback":
        return "包内模板元数据不完整，已按标题回退补全。";
      default:
        return warning.message;
    }
  });
}

export type TemplateSourceFilter = "all" | "builtin" | "project" | "space";

export function templateListQueryForView(input: {
  q: string;
  scope: TemplateSourceFilter;
  category: DocumentTemplateCategory | "all";
  spaceId: string;
}): {
  q?: string;
  scope: "all" | "project" | "space";
  category?: DocumentTemplateCategory;
  spaceId?: string;
  includeBuiltins: boolean;
} {
  return {
    ...(input.q.trim() ? { q: input.q.trim() } : {}),
    scope: input.scope === "builtin" ? "all" : input.scope,
    ...(input.category !== "all" ? { category: input.category } : {}),
    ...(input.spaceId && input.spaceId !== "all"
      ? { spaceId: input.spaceId }
      : {}),
    includeBuiltins: true,
  };
}

export function filterTemplatesByViewSource<
  T extends Pick<DocumentTemplateSummary, "source">,
>(items: readonly T[], scope: TemplateSourceFilter): T[] {
  if (scope === "all") return [...items];
  return items.filter((item) => item.source === scope);
}
