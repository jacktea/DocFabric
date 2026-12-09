import * as React from "react";
import { cn } from "@docfabric/ui/lib/utils";

export type SummaryBarTone =
  "neutral" | "accent" | "success" | "warning" | "danger" | "info";

const SUMMARY_DOT_CLASSES: Record<SummaryBarTone, string> = {
  neutral: "bg-muted-foreground",
  accent: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  info: "bg-info",
};

export interface SummaryBarItem {
  id: string;
  label: string;
  /** Numeric or formatted count; `null` renders neutral `—` without fabricating `0`. */
  value: number | string | null;
  /** Optional 6px semantic dot indicator (never a full pill background). */
  tone?: SummaryBarTone;
  /** Emphasizes primary total count (e.g. "全部"). */
  emphasis?: boolean;
  testId?: string;
}

export interface SummaryBarProps {
  items: readonly SummaryBarItem[];
  /** Optional accessible label for the summary region. */
  ariaLabel?: string;
  /** Optional trailing semantic explanation (e.g. editorial vs publication boundary). */
  hint?: React.ReactNode;
  className?: string;
  "data-testid"?: string;
}

/**
 * Single-line / responsive horizontal count strip for list pages (P2-E30).
 * Replaces stat cards and multi-pill count walls with plain `tabular-nums` text
 * and optional 6px semantic dots.
 */
export const SummaryBar: React.FC<SummaryBarProps> = ({
  items,
  ariaLabel = "统计摘要",
  hint,
  className,
  "data-testid": dataTestId,
}) => {
  if (items.length === 0 && !hint) return null;

  return (
    <div
      role="region"
      aria-label={ariaLabel}
      data-summary-bar=""
      data-testid={dataTestId}
      className={cn(
        "flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-xl border border-border/80 bg-surface px-4 py-2 text-[13px] shadow-xs",
        className,
      )}
    >
      <dl className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {items.map((item, index) => (
          <React.Fragment key={item.id}>
            {index > 0 && (
              <span aria-hidden="true" className="text-border select-none">
                ·
              </span>
            )}
            <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
              {item.tone && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    SUMMARY_DOT_CLASSES[item.tone],
                  )}
                />
              )}
              <dt className="text-xs text-muted-foreground">{item.label}</dt>
              <dd
                data-testid={item.testId}
                className={cn(
                  "text-[13px] text-foreground tabular-nums",
                  item.emphasis ? "font-semibold" : "font-medium",
                )}
              >
                {item.value === null ? "—" : item.value}
              </dd>
            </div>
          </React.Fragment>
        ))}
      </dl>
      {hint && (
        <p className="text-xs leading-5 text-muted-foreground">{hint}</p>
      )}
    </div>
  );
};
