/**
 * P5-T003 FAQ 管理列表的纯派生逻辑（node:test 可测）。
 * 契约口径：listFaqs 无总数、无状态/Audience/语言查询参数——状态摘要与筛选
 * 都是**当前已授权页**上的客户端派生，绝不声称服务器已过滤；分类筛选
 * （categoryId / uncategorized=true）是唯一的服务端查询参数。
 * 分类列表按 categoryId 升序返回，sortOrder 仅为展示提示——展示顺序由这里
 * 客户端按 (sortOrder, name, categoryId) 排，不假设服务端已按 sortOrder 排。
 */

import type {
  CoreFaq,
  CoreFaqCategory,
  FaqVariantDisplayState,
} from "../../services/faqService.ts";
import { faqVariantOf } from "../../services/faqService.ts";

export interface FaqRow {
  faqId: string;
  locales: string[];
  categories: { categoryId: string; name: string; sortOrder: number }[];
  /** 当前显示 Locale 的变体摘要；语言缺失时为 null（不伪造问题文案）。 */
  variant: {
    locale: string;
    question: string;
    editorialState: FaqVariantDisplayState;
    approvedRevision: number | null;
    reviewRevision: number | null;
    audience: string | null;
    applicableProductVersionIds: string[];
  } | null;
  /** 契约未提供列表答案摘要；副行展示同 identity 的其他 Locale（不复制标题）。 */
  otherLocales: string[];
}

/** 当前显示 Locale 下的一行展示数据；variants 缺失（旧快照续页）时诚实降级。 */
export function faqRows(
  faqs: readonly CoreFaq[],
  displayLocale: string,
): FaqRow[] {
  return faqs.map((faq) => {
    const variant = faqVariantOf(faq, displayLocale);
    const otherLocales = faq.locales.filter((l) => l !== displayLocale);
    return {
      faqId: faq.faqId,
      locales: [...faq.locales],
      categories: (faq.categories ?? []).map((c) => ({ ...c })),
      variant: variant
        ? {
            locale: variant.locale,
            question: variant.question,
            editorialState: variant.editorialState,
            approvedRevision: variant.approvedRevision,
            reviewRevision: variant.reviewRevision,
            audience: variant.audience ?? null,
            applicableProductVersionIds: [
              ...(variant.applicableProductVersionIds ?? []),
            ],
          }
        : null,
      otherLocales,
    };
  });
}

export interface FaqStatusStats {
  total: number;
  draft: number;
  in_review: number;
  approved: number;
  archived: number;
  uncategorized: number;
  /** variants 未提供（旧续页快照）的行数——不冒充任何状态计数。 */
  stateUnavailable: number;
}

export function faqStatusStats(rows: readonly FaqRow[]): FaqStatusStats {
  const stats: FaqStatusStats = {
    total: rows.length,
    draft: 0,
    in_review: 0,
    approved: 0,
    archived: 0,
    uncategorized: 0,
    stateUnavailable: 0,
  };
  for (const row of rows) {
    if (row.categories.length === 0) stats.uncategorized += 1;
    if (!row.variant) {
      stats.stateUnavailable += 1;
      continue;
    }
    stats[row.variant.editorialState] += 1;
  }
  return stats;
}

export interface FaqListFilters {
  search?: string;
  status?: "all" | FaqVariantDisplayState;
  audience?: string;
  locale?: string;
  categoryId?: string;
  uncategorized?: boolean;
}

export function filterFaqRows(
  rows: readonly FaqRow[],
  filters: FaqListFilters,
): FaqRow[] {
  const search = filters.search?.trim().toLowerCase();
  return rows.filter((row) => {
    if (
      search &&
      !(
        (row.variant?.question ?? "").toLowerCase().includes(search) ||
        row.faqId.toLowerCase().includes(search)
      )
    )
      return false;
    if (
      filters.status &&
      filters.status !== "all" &&
      row.variant?.editorialState !== filters.status
    )
      return false;
    if (
      filters.audience &&
      filters.audience !== "all" &&
      row.variant?.audience !== filters.audience
    )
      return false;
    if (
      filters.locale &&
      filters.locale !== "all" &&
      !row.locales.includes(filters.locale)
    )
      return false;
    return true;
  });
}

/** 展示顺序：客户端按 (sortOrder, name, categoryId) 排（sortOrder 是提示非顺序保证）。 */
export function sortCategoriesForDisplay(
  categories: readonly CoreFaqCategory[],
): CoreFaqCategory[] {
  return [...categories].sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      a.name.localeCompare(b.name) ||
      a.categoryId.localeCompare(b.categoryId),
  );
}

/** 分类管理器的筛选：active + 可选 archived；归档只读。 */
export function splitCategoriesByLifecycle(
  categories: readonly CoreFaqCategory[],
): {
  active: CoreFaqCategory[];
  archived: CoreFaqCategory[];
} {
  const active: CoreFaqCategory[] = [];
  const archived: CoreFaqCategory[] = [];
  for (const category of categories) {
    (category.lifecycle === "archived" ? archived : active).push(category);
  }
  return { active, archived };
}
