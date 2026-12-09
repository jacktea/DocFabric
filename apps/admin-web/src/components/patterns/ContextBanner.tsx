import * as React from "react";
import { ConsoleIcon } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";

export type ContextBannerTone =
  "neutral" | "info" | "warning" | "success" | "danger";

const BANNER_TONE_CLASSES: Record<ContextBannerTone, string> = {
  neutral: "border-border bg-surface text-foreground",
  info: "border-info-border bg-info-surface text-info-surface-foreground",
  warning:
    "border-warning-border bg-warning-surface text-warning-surface-foreground",
  success:
    "border-success-border bg-success-surface text-success-surface-foreground",
  danger:
    "border-destructive-border bg-destructive-surface text-destructive-surface-foreground",
};

const DEFAULT_BANNER_ICONS: Partial<Record<ContextBannerTone, string>> = {
  info: "info",
  warning: "warning",
  success: "check_circle",
  danger: "error",
};

export interface ContextBannerProps {
  tone?: ContextBannerTone;
  /** Icon name in `@docfabric/ui` `ConsoleIcon`; pass `null` to omit icon. */
  icon?: string | null;
  title?: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  /** Optional right-side action controls (`size="xs"` / `"sm"` buttons). */
  actions?: React.ReactNode;
  role?: "status" | "region" | "alert";
  ariaLabel?: string;
  className?: string;
  "data-testid"?: string;
}

/**
 * Compact single-line contextual banner placed directly below `PageHeader`
 * for AI task progress, archived read-only notices, or scope explanations.
 * Never nest inside `FilterToolbar` or `Section` tables.
 */
export const ContextBanner: React.FC<ContextBannerProps> = ({
  tone = "neutral",
  icon,
  title,
  description,
  children,
  actions,
  role,
  ariaLabel,
  className,
  "data-testid": dataTestId,
}) => {
  const resolvedIcon =
    icon === null ? undefined : (icon ?? DEFAULT_BANNER_ICONS[tone]);
  const resolvedRole =
    role ?? (tone === "danger" || tone === "warning" ? "alert" : "status");

  return (
    <div
      role={resolvedRole}
      aria-label={ariaLabel}
      data-context-banner=""
      data-tone={tone}
      data-testid={dataTestId}
      className={cn(
        "flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-lg border px-3 py-1.5 text-[13px]",
        BANNER_TONE_CLASSES[tone],
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {resolvedIcon && (
          <ConsoleIcon
            name={resolvedIcon}
            size={16}
            className="shrink-0 opacity-90"
          />
        )}
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          {title && <span className="font-medium">{title}</span>}
          {description && (
            <span className="text-xs opacity-90">{description}</span>
          )}
          {children}
        </div>
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
    </div>
  );
};
