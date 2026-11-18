import type { components } from "@docfabric/core-client";
import { formatTruncatedId } from "../patterns/patternHelpers.ts";

type Schemas = components["schemas"];
export type SiteSource = Schemas["SiteSource"];
export type SiteSourceResolutionEntry = Schemas["SiteSourceResolutionEntry"];
export type SiteSourceResolution = Schemas["SiteSourceResolution"];

/** Open source kinds (P6-T005 opens the Project-owned API Definition family). */
export const SOURCE_KINDS: { kind: SiteSource["kind"]; label: string }[] = [
  { kind: "space", label: "知识空间" },
  { kind: "collection", label: "空间内集合" },
  { kind: "faq_category", label: "FAQ 分类" },
  { kind: "api_definition", label: "API 定义" },
];

export function kindLabel(kind: SiteSource["kind"]): string {
  if (kind === "space") return "知识空间";
  if (kind === "collection") return "空间内集合";
  if (kind === "api_definition") return "API 定义";
  return "FAQ 分类";
}

export function scopeLabel(
  source: Pick<SiteSource, "kind" | "spaceId" | "collectionId"> & {
    categoryId?: string | null;
    apiDefinitionId?: string | null;
  },
  spaceName: (id: string) => string | undefined,
  collectionName: (id: string) => string | undefined,
  categoryName?: (id: string) => string | undefined,
  definitionName?: (id: string) => string | undefined,
): string {
  if (source.kind === "api_definition") {
    const id = source.apiDefinitionId ?? "";
    return `API 定义 · ${definitionName?.(id) ?? (id ? formatTruncatedId(id) : "未选择定义")}`;
  }
  if (source.kind === "faq_category") {
    const id = source.categoryId ?? "";
    return `独立 FAQ 分类 · ${categoryName?.(id) ?? (id ? formatTruncatedId(id) : "未选择分类")}`;
  }
  const spaceId = source.spaceId ?? "";
  const space =
    spaceName(spaceId) ?? (spaceId ? formatTruncatedId(spaceId) : "");
  if (source.kind === "space" || !source.collectionId) return space;
  return `${space} / ${collectionName(source.collectionId) ?? formatTruncatedId(source.collectionId)}`;
}

/** Per-source one-line resolution note; archived sources are excluded loudly. */
export function sourceRowSummary(entry: SiteSourceResolutionEntry): string {
  if (entry.kind === "api_definition") {
    const api = entry.api;
    if (!api) return "保存后更新";
    if (api.archivedDefinition) return "归档 Definition · 已从解析排除";
    if (api.noUsableRevision) {
      if (api.excludedReason === "missing_revision")
        return "尚无修订 · 不可发布";
      if (api.excludedReason === "invalid_revision")
        return `最新修订 r${api.definitionRevision ?? "?"} 无效 · 不可发布`;
      if (api.excludedReason === "version_mismatch")
        return "产品版本不适用 · 已排除";
      return "无可用修订 · 不可发布";
    }
    return `r${api.definitionRevision} · ${api.apiVersion ?? ""} · ${api.validationState ?? ""}`;
  }
  if (entry.archivedSpace) return "归档空间 · 已从解析排除";
  if (entry.archivedCategory) return "归档 FAQ 分类 · 已从解析排除";
  return `${entry.candidates} 候选`;
}

export type FunnelRow = {
  target: string;
  usable: number;
  fallback: number;
  hiddenMissingLocale: number;
  hiddenNoApprovedRevision: number;
  excludedVersionMismatch: number;
  excludedArchivedVariant: number;
  /** fallback policy resolves missing translations through the configured
   * fallback Locale; every such use is counted, never masqueraded. */
  fallbackPolicy: boolean;
};

export function funnelRows(resolution: SiteSourceResolution): FunnelRow[] {
  return resolution.locales.map((locale) => ({
    target: locale.target,
    usable: locale.usable,
    fallback: locale.fallback,
    hiddenMissingLocale: locale.hiddenMissingLocale,
    hiddenNoApprovedRevision: locale.hiddenNoApprovedRevision,
    excludedVersionMismatch: locale.excludedVersionMismatch,
    excludedArchivedVariant: locale.excludedArchivedVariant,
    fallbackPolicy: resolution.missingLocalePolicy === "fallback",
  }));
}

/** Draft-vs-saved comparison for the dirty indicator. */
export function sourcesEqual(a: SiteSource[], b: SiteSource[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
