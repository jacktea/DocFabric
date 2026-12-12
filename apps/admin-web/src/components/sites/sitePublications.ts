import type {
  PublicationBuild,
  PublicationSnapshotDetail,
  PublicationSnapshotSummary,
} from "../../services/siteService.ts";

export interface SummaryRow {
  label: string;
  value: number;
  hint: string;
}

/**
 * Assigns deterministic 1-based chronological sequence numbers (`#1` = oldest)
 * for frontend fallback numbering when server `snapshotNo` / `buildNo` is absent
 * in offline or legacy fixtures.
 */
export function chronologicalIndexMap<T extends { createdAt: string }>(
  items: readonly T[],
  getId: (item: T) => string,
): Map<string, number> {
  const sorted = [...items].sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    const validA = Number.isFinite(ta);
    const validB = Number.isFinite(tb);
    if (validA && validB && ta !== tb) return ta - tb;
    if (validA !== validB) return validA ? -1 : 1;
    const ia = getId(a);
    const ib = getId(b);
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  });
  const map = new Map<string, number>();
  sorted.forEach((item, index) => {
    map.set(getId(item), index + 1);
  });
  return map;
}

/**
 * Resolves display sequence numbers for Publication snapshots, prioritizing
 * server-authoritative `snapshotNo` over the transitional fallback map.
 */
export function snapshotSequenceMap<
  T extends { publicationId: string; snapshotNo?: number },
>(
  items: readonly T[],
  fallbackMap: ReadonlyMap<string, number>,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of items) {
    const seq =
      typeof item.snapshotNo === "number" && item.snapshotNo >= 1
        ? item.snapshotNo
        : fallbackMap.get(item.publicationId);
    if (seq !== undefined) map.set(item.publicationId, seq);
  }
  return map;
}

/**
 * Resolves display sequence numbers for Publication builds, prioritizing
 * server-authoritative `buildNo` over the transitional fallback map.
 */
export function buildSequenceMap<
  T extends { buildId: string; buildNo?: number },
>(
  items: readonly T[],
  fallbackMap: ReadonlyMap<string, number>,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of items) {
    const seq =
      typeof item.buildNo === "number" && item.buildNo >= 1
        ? item.buildNo
        : fallbackMap.get(item.buildId);
    if (seq !== undefined) map.set(item.buildId, seq);
  }
  return map;
}

export function formatSnapshotPrefix(
  snapshotNo: number | null | undefined,
): string {
  return typeof snapshotNo === "number" && snapshotNo >= 1
    ? `快照 #${snapshotNo}`
    : "快照";
}

export function formatBuildPrefix(buildNo: number | null | undefined): string {
  return typeof buildNo === "number" && buildNo >= 1
    ? `构建 #${buildNo}`
    : "构建";
}

/** Rows for the snapshot summary card. Values come only from the stored
 * summary — nothing is derived or invented client-side. */
export function summaryRows(summary: PublicationSnapshotSummary): SummaryRow[] {
  const faq = summary.faqs;
  const faqRows: SummaryRow[] = faq
    ? [
        {
          label: "FAQ 来源引用（去重前）",
          value: faq.rawReferences,
          hint: "FAQ 分类来源成员计数之和，独立于文档池",
        },
        {
          label: "FAQ 候选（去重后）",
          value: faq.dedupedCandidates,
          hint: "按 faqId 去重",
        },
        {
          label: "可见 FAQ",
          value: faq.visible,
          hint: "进入快照的精确已批准修订",
        },
        {
          label: "其中显式回退 FAQ",
          value: faq.fallback,
          hint: "以默认语言版本发布的未翻译告警",
        },
        {
          label: "隐藏 FAQ",
          value: faq.hidden,
          hint: "Manifest resolution.hidden kind=faq",
        },
        {
          label: "FAQ 无已批准修订",
          value: faq.hiddenNoApprovedRevision,
          hint: "hidden 分类",
        },
        {
          label: "FAQ 缺失目标语言",
          value: faq.hiddenMissingLocale,
          hint: "hidden 分类",
        },
        {
          label: "FAQ 归档语言变体",
          value: faq.excludedArchivedVariant,
          hint: "hidden 分类",
        },
        {
          label: "归档 FAQ 分类排除",
          value: faq.archivedCategories.length,
          hint: "archivedCategories",
        },
      ]
    : [];
  return [
    {
      label: "来源引用（去重前）",
      value: summary.rawReferences,
      hint: "各来源文档计数之和",
    },
    {
      label: "候选文档（去重后）",
      value: summary.dedupedCandidates,
      hint: "按文档 identity 去重",
    },
    { label: "可见文档", value: summary.visible, hint: "进入快照的精确修订" },
    {
      label: "其中显式回退",
      value: summary.fallback,
      hint: "以默认语言内容发布的未翻译告警",
    },
    {
      label: "隐藏记录",
      value: summary.hidden,
      hint: "Manifest resolution.hidden",
    },
    {
      label: "缺失目标语言",
      value: summary.hiddenMissingLocale,
      hint: "hidden 分类",
    },
    {
      label: "无已批准修订",
      value: summary.hiddenNoApprovedRevision,
      hint: "hidden 分类",
    },
    {
      label: "归档语言变体",
      value: summary.excludedArchivedVariant,
      hint: "hidden 分类",
    },
    {
      label: "归档空间排除",
      value: summary.archivedSpaces,
      hint: "archivedSpaces",
    },
    {
      label: "导航丢弃页面",
      value: summary.navDroppedPages,
      hint: "不可见或来源外的导航节点",
    },
    { label: "导航树", value: summary.navigationTrees, hint: "每目标语言一棵" },
    { label: "固定 Snippet", value: summary.snippets, hint: "精确已批准修订" },
    { label: "固定素材版本", value: summary.assets, hint: "生成时最新版本" },
    ...(summary.documentLinks
      ? [
          {
            label: "文档链接（已解析）",
            value: summary.documentLinks.resolved,
            hint: "目标在本次发布可见集合且锚点有效",
          },
          {
            label: "文档链接降级为文字",
            value: summary.documentLinks.textOnly,
            hint: "目标不在发布范围或锚点缺失；读者只看到作者文字",
          },
          {
            label: "其中锚点缺失",
            value: summary.documentLinks.anchorMissing,
            hint: "目标文档可见但固定正文没有该块",
          },
        ]
      : []),
    ...(summary.excerpts
      ? [
          {
            label: "段落摘录（总数）",
            value: summary.excerpts.total,
            hint: "每个 documentRef 恰有一条冻结/占位记录",
          },
          {
            label: "可用摘录",
            value: summary.excerpts.available,
            hint: "目标块已冻结进发布摘录清单（Publication V2）",
          },
          {
            label: "不可用摘录",
            value: summary.excerpts.unavailable,
            hint: "缺少已批准修订、块缺失或不可读取",
          },
          {
            label: "受限范围摘录",
            value: summary.excerpts.scopeRestricted,
            hint: "目标空间非 inherit 且未列入本站来源",
          },
          {
            label: "绑定型块摘录",
            value: summary.excerpts.bindingUnsupported,
            hint: "目标块子树含素材/片段/引用，无法冻结",
          },
          {
            label: "来源外摘录",
            value: summary.excerpts.outsideSources,
            hint: "内容已冻结，但目标不在本站来源（仅发布者可见）",
          },
          {
            label: "受众风险摘录",
            value: summary.excerpts.audienceRisk,
            hint: "公开站点含非 Public 受众内容，需风险确认",
          },
        ]
      : []),
    ...faqRows,
  ];
}

/** Human labels for the closed generation-rejection pointers. Unknown
 * pointers fall back to the raw pointer so nothing is silently dropped. */
const POINTER_LABELS: [RegExp, string][] = [
  [/^\/accessMode$/, "访问模式受限：当前仅支持公开或受限模式"],
  [/^\/fallbackLocale$/, "回退语言必须等于默认语言"],
  [/^\/routes$/, "读者路由冲突"],
  [/^\/snippets$/, "Snippet 依赖无法固定（未批准或成环）"],
  [/^\/documents\/([^/]+)\/audience$/, "文档 $1 的 Audience 需管理员风险确认"],
  [/^\/faqs\/([^/]+)\/audience$/, "FAQ $1 的受众分类需项目管理员风险确认"],
  [/^\/documents\/([^/]+)\/blocks\/(.+)$/, "文档 $1 的引用块 $2 无法固定"],
  [/^\/snippets\/([^/]+)\/revision$/, "Snippet $1 的修订无法固定"],
];

export function issueLabel(pointer: string, code: string): string {
  for (const [pattern, label] of POINTER_LABELS) {
    const match = pattern.exec(pointer);
    if (!match) continue;
    return (
      label.replace("$1", match[1] ?? "").replace("$2", match[2] ?? "") +
      `（${code}）`
    );
  }
  return `${pointer}（${code}）`;
}

/** Deterministic idempotency key prefix per site so retries in one session
 * replay instead of stacking new snapshots; the suffix rotates per click. */
export function snapshotKey(siteId: string, nonce: number): string {
  return `pb-snap-${siteId}-${nonce}`
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 128);
}

export interface ManifestOutline {
  documents: number;
  navigation: number;
  locales: string[];
  routes: string[];
}

/** Read-only outline of the frozen manifest for the detail view. */
export function manifestOutline(
  detail: PublicationSnapshotDetail,
): ManifestOutline {
  const manifest = detail.manifest;
  const documents = Array.isArray(manifest.documents)
    ? (manifest.documents as unknown[])
    : [];
  const navigation = Array.isArray(manifest.navigation)
    ? (manifest.navigation as unknown[])
    : [];
  const locales =
    manifest.locales && typeof manifest.locales === "object"
      ? (((manifest.locales as { targets?: unknown }).targets as string[]) ??
        [])
      : [];
  const routes = documents
    .map((entry) => (entry as { route?: unknown }).route)
    .filter((route): route is string => typeof route === "string")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, 20);
  return {
    documents: documents.length,
    navigation: navigation.length,
    locales,
    routes,
  };
}

/**
 * Returns true only when a build that was pending in the previous read is
 * succeeded now. Historical succeeded builds and the first read of the panel
 * never trigger `onActivated()`, which used to refresh `GET /sites/{id}` on
 * every 1.5s poll even when no build was running.
 */
export function pendingBuildCompleted(
  previousStates: ReadonlyMap<string, PublicationBuild["state"]> | null,
  next: readonly PublicationBuild[],
): boolean {
  if (!previousStates) return false;
  return next.some((item) => {
    const previousState = previousStates.get(item.buildId);
    return (
      item.state === "succeeded" &&
      previousState !== undefined &&
      previousState !== "succeeded" &&
      previousState !== "failed"
    );
  });
}
