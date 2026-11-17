import * as React from "react";
import { Button, ConsoleIcon } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import {
  formatPaginationSummary,
  type PaginationSummaryInput,
} from "./patternHelpers.ts";

export { formatPaginationSummary, type PaginationSummaryInput };

export interface PaginationBarProps {
  /** Custom summary node; overrides auto-formatted summary when supplied. */
  summary?: React.ReactNode;
  itemCount?: number;
  total?: number | null;
  pageNumber?: number;
  pageSize?: number;
  maskedTotalHint?: string;
  onPrev?: () => void;
  onNext?: () => void;
  prevDisabled?: boolean;
  nextDisabled?: boolean;
  loading?: boolean;
  prevLabel?: string;
  nextLabel?: string;
  extra?: React.ReactNode;
  className?: string;
}

/**
 * Server cursor/offset pagination footer backed by `@docfabric/ui` `Button`.
 * Preserves server cursor boundaries and never slices or invents full-dataset totals.
 */
export const PaginationBar: React.FC<PaginationBarProps> = ({
  summary,
  itemCount = 0,
  total,
  pageNumber = 1,
  pageSize,
  maskedTotalHint,
  onPrev,
  onNext,
  prevDisabled = false,
  nextDisabled = false,
  loading = false,
  prevLabel = "上一页",
  nextLabel = "下一页",
  extra,
  className,
}) => {
  const renderedSummary =
    summary ??
    formatPaginationSummary({
      itemCount,
      total,
      pageNumber,
      pageSize,
      hasNext: Boolean(onNext) && !nextDisabled,
      maskedTotalHint,
    });

  return (
    <nav
      aria-label="分页导航"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2 tabular-nums">
        <span>{renderedSummary}</span>
        {extra}
      </div>
      {(onPrev || onNext) && (
        <div className="flex items-center gap-2">
          {onPrev && (
            <Button
              size="sm"
              variant="outline"
              disabled={prevDisabled || loading}
              onClick={onPrev}
            >
              <ConsoleIcon name="chevron_left" size={14} />
              {prevLabel}
            </Button>
          )}
          {onNext && (
            <Button
              size="sm"
              variant="outline"
              disabled={nextDisabled || loading}
              onClick={onNext}
            >
              {nextLabel}
              <ConsoleIcon name="chevron_right" size={14} />
            </Button>
          )}
        </div>
      )}
    </nav>
  );
};
