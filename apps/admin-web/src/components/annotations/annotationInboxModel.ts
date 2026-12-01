import type {
  AnnotationInboxItem,
  AnnotationInboxScope,
  DocumentAnnotationThreadStatusFilter,
} from "../../services/annotationService.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";

export const ANNOTATION_INBOX_POLL_INTERVAL_MS = 45_000;
export const ANNOTATION_INBOX_PAGE_SIZE = 20;

export const ANNOTATION_INBOX_SCOPE_TABS: readonly {
  value: AnnotationInboxScope;
  label: string;
}[] = [
  { value: "mentioned", label: "@提到我" },
  { value: "participating", label: "我参与的" },
  { value: "all_open", label: "项目未解决" },
];

export const ANNOTATION_INBOX_STATUS_OPTIONS: readonly {
  value: DocumentAnnotationThreadStatusFilter;
  label: string;
}[] = [
  { value: "all", label: "全部" },
  { value: "open", label: "未解决" },
  { value: "resolved", label: "已解决" },
];

/**
 * Formats the project TopBar unread mention badge (`> 99` -> `99+`).
 */
export function formatUnreadMentionBadge(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  if (count > 99) return "99+";
  return String(Math.floor(count));
}

/**
 * Builds the canonical hash route for opening an inbox item in its Space/Document
 * with exact `locale` and `?annotationThreadId=<threadId>`.
 */
export function buildAnnotationInboxItemHash(params: {
  projectId: string;
  item: Pick<
    AnnotationInboxItem,
    "spaceId" | "documentId" | "locale" | "threadId"
  >;
  demo?: boolean;
}): string {
  return buildSpaceDocHash({
    projectId: params.projectId,
    spaceId: params.item.spaceId,
    documentId: params.item.documentId,
    locale: params.item.locale,
    annotationThreadId: params.item.threadId,
    demo: params.demo ? "fixture" : false,
  });
}

/**
 * Parses `annotationThreadId` query parameter from a hash URL.
 */
export function parseAnnotationThreadIdFromHash(hash: string): string | null {
  const queryPart = hash.split("?")[1] ?? "";
  if (!queryPart) return null;
  const raw = new URLSearchParams(queryPart).get("annotationThreadId")?.trim();
  return raw || null;
}

/**
 * Appends cursor-paginated inbox items while preserving existing order and
 * deduplicating by `threadId`.
 */
export function mergeAnnotationInboxPages(
  existing: readonly AnnotationInboxItem[],
  incoming: readonly AnnotationInboxItem[],
): AnnotationInboxItem[] {
  const seen = new Set(existing.map((item) => item.threadId));
  const merged = [...existing];
  for (const item of incoming) {
    if (seen.has(item.threadId)) continue;
    seen.add(item.threadId);
    merged.push(item);
  }
  return merged;
}

/**
 * Optimistically marks specific threads (or all loaded threads) as read in memory.
 */
export function markInboxItemsReadLocally(
  items: readonly AnnotationInboxItem[],
  options: { threadIds?: readonly string[]; markAll?: boolean },
): AnnotationInboxItem[] {
  const targetIds = options.threadIds ? new Set(options.threadIds) : null;
  return items.map((item) => {
    if (!item.unread) return item;
    if (!options.markAll && (!targetIds || !targetIds.has(item.threadId))) {
      return item;
    }
    return {
      ...item,
      unread: false,
      unreadMentionCount: 0,
    };
  });
}

/**
 * Returns a contextual empty-state description for the active inbox filter set.
 */
export function describeAnnotationInboxEmptyState(options: {
  scope: AnnotationInboxScope;
  status: DocumentAnnotationThreadStatusFilter;
  unreadOnly: boolean;
}): { title: string; description: string } {
  if (options.unreadOnly) {
    return {
      title: "暂无未读批注提醒",
      description:
        "当前筛选条件下没有未读的 @提及 批注，可关闭「仅看未读」查看历史记录。",
    };
  }
  if (options.scope === "mentioned") {
    return {
      title: "暂无 @提到我 的批注",
      description: "当其他成员在文档批注或回复中 @提及 您时，将显示在此处。",
    };
  }
  if (options.scope === "participating") {
    return {
      title: "暂无我参与的批注",
      description: "您发起、回复或被 @提及 的文档批注线程将汇聚在这里。",
    };
  }
  return {
    title: "当前项目暂无未解决批注",
    description:
      options.status === "resolved"
        ? "「项目未解决」分栏仅展示仍处于未解决状态的批注线程。"
        : "所有可访问文档的未解决批注都已处理完毕。",
  };
}
