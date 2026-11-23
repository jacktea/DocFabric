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

export interface DisambiguatableItem {
  id: string;
  label: string;
  secondary?: string | null;
}

/**
 * Returns the trailing 6 characters of an identifier for concise disambiguation
 * when two or more items share the same human-readable name.
 */
export function shortIdentifierHint(id: string): string {
  return id.length <= 6 ? id : id.slice(-6);
}

/**
 * Formats candidate display labels cleanly: returns `item.label` alone when unique,
 * and appends `secondary` (e.g. email or space name) or a 6-character short ID hint
 * only when duplicate labels exist in the same candidate set.
 */
export function buildDisambiguatedLabels<T extends DisambiguatableItem>(
  items: readonly T[],
): Map<string, string> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = item.label.trim();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const result = new Map<string, string>();
  for (const item of items) {
    const key = item.label.trim();
    const isDuplicate = (counts.get(key) ?? 0) > 1;
    if (!isDuplicate) {
      result.set(item.id, item.label);
    } else {
      const disambiguator =
        item.secondary?.trim() || shortIdentifierHint(item.id);
      result.set(item.id, `${item.label}（${disambiguator}）`);
    }
  }
  return result;
}

export interface CopyableIdTruncateOptions {
  head?: number;
  tail?: number;
}

/**
 * Formats an identifier or SHA-256 digest into a compact prefix+tail representation
 * when its length exceeds `head + tail + 3`, preserving short identifiers intact.
 */
export function formatTruncatedId(
  value: string,
  truncate: boolean | CopyableIdTruncateOptions = true,
): string {
  if (!value || truncate === false) return value;
  const head = typeof truncate === "object" ? (truncate.head ?? 10) : 10;
  const tail = typeof truncate === "object" ? (truncate.tail ?? 6) : 6;
  if (head <= 0 || tail <= 0) return value;
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export type TableRowIconPlacement = "left" | "right" | "only";

const TRAILING_NAVIGATION_ICONS = new Set(["arrow_forward", "open_in_new"]);

/**
 * Resolves the canonical icon placement for a table row button per admin-ui spec §5.2:
 * navigation/external-link icons go on the right; action/tool icons go on the left.
 */
export function resolveTableRowIconPlacement(
  icon?: string,
  explicit?: TableRowIconPlacement,
): TableRowIconPlacement | undefined {
  if (!icon) return undefined;
  if (explicit) return explicit;
  return TRAILING_NAVIGATION_ICONS.has(icon) ? "right" : "left";
}

export interface PartitionableOverflowAction {
  id: string;
  label: string;
  icon?: string;
  variant?: "default" | "destructive";
  disabled?: boolean;
}

export interface PartitionedTableRowActions<
  TInline extends {
    id: string;
    label: string;
    icon?: string;
    tone?: "default" | "destructive";
    disabled?: boolean;
  },
  TOverflow extends PartitionableOverflowAction,
> {
  visibleInline: readonly TInline[];
  normalOverflow: readonly (TOverflow | TInline)[];
  destructiveOverflow: readonly (TOverflow | TInline)[];
  hasOverflow: boolean;
}

/**
 * Enforces the 2+1 table row action budget per admin-ui spec §5.2:
 * at most `maxInline` (default 2) inline buttons stay directly visible, any excess
 * spills into the overflow menu, and destructive items are grouped at the bottom.
 */
export function partitionTableRowActions<
  TInline extends {
    id: string;
    label: string;
    icon?: string;
    tone?: "default" | "destructive";
    disabled?: boolean;
  },
  TOverflow extends PartitionableOverflowAction,
>(
  inlineActions: readonly TInline[],
  overflowActions: readonly TOverflow[],
  maxInline = 2,
): PartitionedTableRowActions<TInline, TOverflow> {
  const cap = Math.max(0, maxInline);
  const visibleInline = inlineActions.slice(0, cap);
  const spilledInline = inlineActions.slice(cap);

  const normalOverflow: (TOverflow | TInline)[] = [];
  const destructiveOverflow: (TOverflow | TInline)[] = [];

  for (const item of spilledInline) {
    if (item.tone === "destructive") {
      destructiveOverflow.push(item);
    } else {
      normalOverflow.push(item);
    }
  }
  for (const item of overflowActions) {
    if (item.variant === "destructive") {
      destructiveOverflow.push(item);
    } else {
      normalOverflow.push(item);
    }
  }

  return {
    visibleInline,
    normalOverflow,
    destructiveOverflow,
    hasOverflow: normalOverflow.length > 0 || destructiveOverflow.length > 0,
  };
}
