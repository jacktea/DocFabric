import { viewErrorKind, type ViewError } from "../common/listStates.ts";

export type AsyncStateMode =
  "loading" | "empty" | "no-results" | "error" | "unauthorized";

/**
 * Pure helper computing the canonical AsyncState presentation mode from inputs.
 * Enforces strict mutual exclusivity: loading > error/unauthorized > no-results > empty.
 */
export function resolveAsyncStateMode(input: {
  state?: AsyncStateMode;
  error?: ViewError | null;
}): AsyncStateMode {
  if (input.state === "loading") return "loading";
  if (input.state === "unauthorized") return "unauthorized";
  if (input.state === "error" || input.error) {
    const kind = input.error ? viewErrorKind(input.error.err) : "generic";
    return kind === "generic" ? "error" : "unauthorized";
  }
  return input.state ?? "empty";
}

export interface PaginationSummaryInput {
  itemCount: number;
  /** Known visible total (e.g. search hits); pass `null` or `undefined` when cursor pagination masks or omits total. */
  total?: number | null;
  /** 1-based page number for display in cursor or offset views. */
  pageNumber?: number;
  pageSize?: number;
  hasNext?: boolean;
  /** Optional explanation shown when server masks or omits exact total counts. */
  maskedTotalHint?: string;
}

/**
 * Pure summary formatter for server-paginated lists.
 * Never fabricates a global total when the server only returns cursor slices.
 */
export function formatPaginationSummary({
  itemCount,
  total,
  pageNumber = 1,
  pageSize,
  hasNext,
  maskedTotalHint,
}: PaginationSummaryInput): string {
  if (typeof total === "number") {
    if (total === 0 || itemCount === 0) {
      return "共 0 条";
    }
    if (pageSize && pageSize > 0) {
      const start = (pageNumber - 1) * pageSize + 1;
      const end = start + itemCount - 1;
      return `显示 ${start}–${end} / 共 ${total} 条（第 ${pageNumber} 页）`;
    }
    return `第 ${pageNumber} 页 · 当前 ${itemCount} / 共 ${total} 条`;
  }

  const pageLabel = `第 ${pageNumber} 页 · 当前页 ${itemCount} 条`;
  const cursorTail = hasNext ? "存在下一页" : "已到末页";
  return maskedTotalHint
    ? `${pageLabel}（${cursorTail} · ${maskedTotalHint}）`
    : `${pageLabel}（${cursorTail}）`;
}
