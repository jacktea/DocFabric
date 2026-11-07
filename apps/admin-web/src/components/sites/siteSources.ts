import type { components } from "@docfabric/core-client";

type Schemas = components["schemas"];
export type SiteSource = Schemas["SiteSource"];
export type SiteSourceResolutionEntry = Schemas["SiteSourceResolutionEntry"];
export type SiteSourceResolution = Schemas["SiteSourceResolution"];

/** Open source kinds; API definitions stay an explicit closed entry. */
export const SOURCE_KINDS: { kind: SiteSource["kind"]; label: string }[] = [
  { kind: "space", label: "知识空间" },
  { kind: "collection", label: "空间内集合" },
  { kind: "faq_category", label: "FAQ 分类" },
];

/** Explicitly unopened source families — displayed, never mocked. */
export const CLOSED_SOURCE_KINDS: { label: string; note: string }[] = [
  { label: "API 定义", note: "Phase 6 开放" },
];

export function kindLabel(kind: SiteSource["kind"]): string {
  if (kind === "space") return "知识空间";
  if (kind === "collection") return "空间内集合";
  return "FAQ 分类";
}

export function scopeLabel(
  source: Pick<SiteSource, "kind" | "spaceId" | "collectionId"> & {
    categoryId?: string | null;
  },
  spaceName: (id: string) => string | undefined,
  collectionName: (id: string) => string | undefined,
  categoryName?: (id: string) => string | undefined,
): string {
  if (source.kind === "faq_category") {
    return `独立 FAQ 分类 · ${categoryName?.(source.categoryId ?? "") ?? source.categoryId ?? "未选择分类"}`;
  }
  const space = spaceName(source.spaceId ?? "") ?? source.spaceId ?? "";
  if (source.kind === "space" || !source.collectionId) return space;
  return `${space} / ${collectionName(source.collectionId) ?? source.collectionId}`;
}

/** Per-source one-line resolution note; archived sources are excluded loudly. */
export function sourceRowSummary(entry: SiteSourceResolutionEntry): string {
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
