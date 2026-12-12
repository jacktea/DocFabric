// 复用内容选择器纯模型（P2-T097）：
// 严格按当前 locale 解析候选片段来源（优先最新已批准修订，无批准则回退当前 locale 草稿，
// 绝不跨语种静默回退），过滤已归档与自身 snippetId，并提供状态/关键词筛选与降级标签格式化。

import {
  snippetContentKinds,
  type CoreSnippet,
  type SnippetBody,
  type SnippetService,
} from "../../services/snippetService.ts";

export type SnippetPickerStatusFilter = "all" | "approved" | "draft";
export type SnippetPickerInsertMode = "copy" | "ref";

export interface SnippetPickerInsertMeta {
  snippetId: string;
  snippetName: string;
  locale: string;
  sourceKind: "approved" | "draft";
  revision: number | null;
  degradedKinds: string[];
}

export interface SnippetPickerCandidate {
  snippet: CoreSnippet;
  locale: string;
  /** 当前语种可用性：已批准优先 / 仅草稿 / 当前语种暂无内容。 */
  availability: "approved" | "draft" | "missing_locale";
  /** 当前语种最新已批准修订号；无已批准修订时为 null。 */
  approvedRevision: number | null;
  /** 用于「插入为可编辑内容」的正文（优先最新已批准修订，否则当前草稿）。 */
  copyBody: SnippetBody | null;
  copySource: "approved" | "draft" | null;
  contentKinds: string[];
  selectable: boolean;
  unavailableReason?: string;
}

const DEGRADED_KIND_LABELS: Record<string, string> = {
  details: "折叠块 (Details)",
  snippetRef: "关联引用 (Snippet)",
  documentRef: "文档摘录引用",
  apiRef: "API 引用",
  embed: "外部嵌入",
  mention: "@提及",
  image: "图片",
  attachment: "附件",
  tabs: "标签页 (Tabs)",
  steps: "步骤条 (Steps)",
  callout: "提示块",
  blockquote: "引用块",
  table: "表格",
};

/** 将 KDoc 降级块类型列表转为面向作者的可读中文提示。 */
export function formatDegradedKinds(kinds: readonly string[]): string {
  if (kinds.length === 0) return "";
  return kinds.map((kind) => DEGRADED_KIND_LABELS[kind] ?? kind).join("、");
}

function isNotFoundError(err: unknown): boolean {
  return Boolean(
    err &&
    typeof err === "object" &&
    (err as { status?: unknown }).status === 404,
  );
}

/** Bounded parallel map: at most `concurrency` per-Snippet reads in flight. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const index = next++;
      results[index] = await worker(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, run),
  );
  return results;
}

/**
 * 加载项目内可用作复用插入的候选 Snippet 列表：
 * - 自动排除 `lifecycle === "archived"` 已归档片段；
 * - 若传入 `excludeSnippetId`，排除自身防自循环；
 * - 按当前 `locale` 严格解析来源（已批准修订优先 -> 当前语种草稿回退 -> 缺语言不可选）。
 */
export async function loadSnippetPickerCandidates(input: {
  projectId: string;
  locale: string;
  snippetService: SnippetService;
  excludeSnippetId?: string;
  /** Server-side literal name/ID filter (`q`); debounced by the picker. */
  search?: string;
  signal?: AbortSignal;
}): Promise<SnippetPickerCandidate[]> {
  const { projectId, locale, snippetService, excludeSnippetId, signal } = input;
  if (!snippetService.demo) {
    // P8-T017 lightweight path: one paged list read per page with
    // `includeCounts=true` (status/reference/locales), no per-Snippet
    // draft+revision reads. The body of the selected candidate is loaded on
    // demand by `loadSnippetPickerCandidateBody`.
    const collected: CoreSnippet[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 30; page += 1) {
      signal?.throwIfAborted();
      const res = await snippetService.listSnippets(
        projectId,
        {
          cursor,
          limit: 100,
          includeCounts: true,
          lifecycle: "active",
          ...(input.search?.trim() ? { search: input.search.trim() } : {}),
        },
        signal,
      );
      for (const item of res.items) {
        if (item.lifecycle === "archived") continue;
        if (excludeSnippetId && item.snippetId === excludeSnippetId) continue;
        collected.push(item);
      }
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    const deduped = new Map<string, CoreSnippet>();
    for (const item of collected) {
      if (!deduped.has(item.snippetId)) deduped.set(item.snippetId, item);
    }
    return [...deduped.values()].map((snippet) => {
      const hasLocale = (snippet.locales ?? []).includes(locale);
      const approved =
        Boolean(snippet.approvedRevision) && !snippet.hasUnapprovedChanges;
      return {
        snippet,
        locale,
        availability: !hasLocale
          ? "missing_locale"
          : approved
            ? "approved"
            : "draft",
        approvedRevision: approved ? (snippet.approvedRevision ?? null) : null,
        copyBody: null,
        copySource: null,
        contentKinds: [],
        selectable: hasLocale,
        unavailableReason: hasLocale ? undefined : "当前语言暂无内容",
      };
    });
  }
  const collected: CoreSnippet[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < 30; page += 1) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const res = await snippetService.listSnippets(
      projectId,
      {
        cursor,
        limit: 100,
        ...(input.search?.trim() ? { search: input.search.trim() } : {}),
      },
      signal,
    );
    for (const item of res.items) {
      if (item.lifecycle === "archived") continue;
      if (excludeSnippetId && item.snippetId === excludeSnippetId) continue;
      collected.push(item);
    }
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }

  const deduped = new Map<string, CoreSnippet>();
  for (const item of collected) {
    if (!deduped.has(item.snippetId)) deduped.set(item.snippetId, item);
  }
  const activeSnippets = [...deduped.values()];

  const candidates = await mapWithConcurrency(
    activeSnippets,
    6,
    async (snippet): Promise<SnippetPickerCandidate> => {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      let revisions = [] as Awaited<
        ReturnType<SnippetService["listSnippetRevisions"]>
      >;
      try {
        revisions = await snippetService.listSnippetRevisions(
          snippet.snippetId,
          locale,
          signal,
        );
      } catch (err) {
        if (!isNotFoundError(err)) throw err;
        revisions = [];
      }

      const approved = revisions
        .filter((rev) => rev.approvedAt !== null)
        .sort((a, b) => b.revision - a.revision);
      const latestApproved = approved[0] ?? null;

      if (latestApproved) {
        return {
          snippet,
          locale,
          availability: "approved",
          approvedRevision: latestApproved.revision,
          copyBody: latestApproved.body,
          copySource: "approved",
          contentKinds: snippetContentKinds(latestApproved.body),
          selectable: true,
        };
      }

      try {
        const draft = await snippetService.getSnippetDraft(
          snippet.snippetId,
          locale,
          signal,
        );
        return {
          snippet,
          locale,
          availability: "draft",
          approvedRevision: null,
          copyBody: draft.value.body,
          copySource: "draft",
          contentKinds: snippetContentKinds(draft.value.body),
          selectable: true,
        };
      } catch (err) {
        if (!isNotFoundError(err)) throw err;
        return {
          snippet,
          locale,
          availability: "missing_locale",
          approvedRevision: null,
          copyBody: null,
          copySource: null,
          contentKinds: [],
          selectable: false,
          unavailableReason: "当前语言暂无内容",
        };
      }
    },
    signal,
  );

  return candidates;
}

/**
 * P8-T017: resolve the exact-locale body for one candidate on demand.
 * Reads the bounded revision history once (latest approved wins) and falls back
 * to the current-locale draft; never guesses across Locales.
 */
export async function loadSnippetPickerCandidateBody(
  candidate: SnippetPickerCandidate,
  snippetService: SnippetService,
  signal?: AbortSignal,
): Promise<SnippetPickerCandidate> {
  if (candidate.copyBody) return candidate;
  if (!candidate.selectable) return candidate;
  try {
    const revisions = await snippetService.listSnippetRevisions(
      candidate.snippet.snippetId,
      candidate.locale,
      signal,
    );
    const approved = revisions
      .filter((rev) => rev.approvedAt !== null)
      .sort((a, b) => b.revision - a.revision)[0];
    if (approved) {
      return {
        ...candidate,
        availability: "approved",
        approvedRevision: approved.revision,
        copyBody: approved.body,
        copySource: "approved",
        contentKinds: snippetContentKinds(approved.body),
        selectable: true,
        unavailableReason: undefined,
      };
    }
    const draft = await snippetService.getSnippetDraft(
      candidate.snippet.snippetId,
      candidate.locale,
      signal,
    );
    return {
      ...candidate,
      availability: "draft",
      approvedRevision: null,
      copyBody: draft.value.body,
      copySource: "draft",
      contentKinds: snippetContentKinds(draft.value.body),
      selectable: true,
      unavailableReason: undefined,
    };
  } catch (err) {
    if (!isNotFoundError(err)) throw err;
    return {
      ...candidate,
      availability: "missing_locale",
      approvedRevision: null,
      copyBody: null,
      copySource: null,
      contentKinds: [],
      selectable: false,
      unavailableReason: "当前语言暂无内容",
    };
  }
}

/** 按关键词（标题 / ID）与状态筛选候选片段。 */
export function filterSnippetPickerCandidates(
  candidates: readonly SnippetPickerCandidate[],
  filter: {
    search: string;
    status: SnippetPickerStatusFilter;
  },
): SnippetPickerCandidate[] {
  const query = filter.search.trim().toLowerCase();
  return candidates.filter((candidate) => {
    if (filter.status === "approved" && candidate.availability !== "approved") {
      return false;
    }
    if (filter.status === "draft" && candidate.availability !== "draft") {
      return false;
    }
    if (!query) return true;
    return (
      candidate.snippet.name.toLowerCase().includes(query) ||
      candidate.snippet.snippetId.toLowerCase().includes(query)
    );
  });
}

/** 仅当宿主允许关联引用、片段可选且当前语种存在已批准修订时，才可作为关联引用插入。 */
export function canInsertAsLinkedRef(
  candidate: SnippetPickerCandidate | null | undefined,
  allowLinkedRef: boolean,
): boolean {
  return Boolean(
    allowLinkedRef &&
    candidate &&
    candidate.selectable &&
    candidate.approvedRevision !== null,
  );
}

/** 根据当前候选片段与宿主权限解析实际生效的插入模式（不合法的引用模式自动回落副本）。 */
export function resolveInsertModeForCandidate(
  candidate: SnippetPickerCandidate | null | undefined,
  requestedMode: SnippetPickerInsertMode,
  allowLinkedRef: boolean,
): SnippetPickerInsertMode {
  if (!allowLinkedRef) return "copy";
  if (requestedMode === "ref" && canInsertAsLinkedRef(candidate, true)) {
    return "ref";
  }
  return "copy";
}
