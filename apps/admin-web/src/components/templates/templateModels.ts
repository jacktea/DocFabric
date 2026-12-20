import {
  templateWarningLabel,
  type CreateDocumentTemplateInput,
  type DocumentTemplate,
  type DocumentTemplateCategory,
  type DocumentTemplateCategoryItem,
  type DocumentTemplateListQuery,
  type DocumentTemplateService,
  type DocumentTemplateSource,
  type DocumentTemplateSummary,
  type DocumentTemplateWarning,
} from "../../services/documentTemplateService.ts";
import type { SpaceItem } from "../../types.ts";

export const BUILTIN_TEMPLATE_CATEGORY_LABELS: Record<string, string> = {
  prd: "PRD",
  sop: "SOP",
  postmortem: "故障复盘",
  release_notes: "Release Notes",
  custom: "自定义",
};

export const TEMPLATE_CATEGORY_LABELS: Record<string, string> =
  BUILTIN_TEMPLATE_CATEGORY_LABELS;

export const TEMPLATE_SOURCE_LABELS: Record<DocumentTemplateSource, string> = {
  builtin: "内置模板",
  project: "项目模板",
  space: "空间模板",
};

export const TEMPLATE_CATEGORY_OPTIONS: Array<{
  value: DocumentTemplateCategory;
  label: string;
}> = Object.keys(BUILTIN_TEMPLATE_CATEGORY_LABELS).map((value) => ({
  value,
  label: BUILTIN_TEMPLATE_CATEGORY_LABELS[value]!,
}));

export function buildTemplateCategoryOptions(
  categories: readonly DocumentTemplateCategoryItem[],
): Array<{ value: string; label: string }> {
  if (categories.length === 0) return TEMPLATE_CATEGORY_OPTIONS;
  return categories.map((item) => ({
    value: item.categoryId,
    label: item.name,
  }));
}

export function resolveTemplateCategoryLabel(
  templateOrCategoryId:
    string | Pick<DocumentTemplateSummary, "category" | "categoryName">,
  categories?: readonly DocumentTemplateCategoryItem[],
): string {
  if (typeof templateOrCategoryId !== "string") {
    if (templateOrCategoryId.categoryName) {
      return templateOrCategoryId.categoryName;
    }
    return resolveTemplateCategoryLabel(
      templateOrCategoryId.category,
      categories,
    );
  }
  const matched = categories?.find(
    (item) => item.categoryId === templateOrCategoryId,
  );
  if (matched) return matched.name;
  return (
    BUILTIN_TEMPLATE_CATEGORY_LABELS[templateOrCategoryId] ??
    templateOrCategoryId
  );
}

export function templateCategoryLabel(
  category: DocumentTemplateCategory,
  categories?: readonly DocumentTemplateCategoryItem[],
): string {
  return resolveTemplateCategoryLabel(category, categories);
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

const TEMPLATE_WRITE_ROLES = new Set(["administrator", "reviewer", "editor"]);

export function spaceCanWriteTemplate(
  space: SpaceItem,
  ctx: Pick<TemplateWriteContext, "demo">,
): boolean {
  if (space.lifecycle !== "active") return false;
  if (ctx.demo) return true;
  return Boolean(space.role && TEMPLATE_WRITE_ROLES.has(space.role));
}

export function projectCanWriteTemplate(ctx: TemplateWriteContext): boolean {
  if (ctx.projectArchived) return false;
  if (ctx.demo) return true;
  return Boolean(ctx.projectRole && TEMPLATE_WRITE_ROLES.has(ctx.projectRole));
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

export async function listAllDocumentTemplates(
  service: Pick<DocumentTemplateService, "listTemplates">,
  projectId: string,
  query: Omit<DocumentTemplateListQuery, "cursor" | "limit"> = {},
  signal?: AbortSignal,
): Promise<DocumentTemplateSummary[]> {
  const items: DocumentTemplateSummary[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  for (let pages = 0; pages < 50; pages += 1) {
    const page = await service.listTemplates(
      projectId,
      { ...query, cursor, limit: 100 },
      signal,
    );
    items.push(...page.items);
    const next = page.nextCursor;
    if (!next || next === cursor || seen.has(next)) break;
    seen.add(next);
    cursor = next;
  }
  return items;
}

export function templateWarningsSummary(
  warnings: readonly DocumentTemplateWarning[] | undefined,
): string[] {
  return (warnings ?? []).map(
    (warning) => templateWarningLabel(warning) || warning.message,
  );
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
