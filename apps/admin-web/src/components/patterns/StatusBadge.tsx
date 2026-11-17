import * as React from "react";
import { Badge, ConsoleIcon, type BadgeProps } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";

export type StatusTone =
  "neutral" | "accent" | "success" | "warning" | "danger" | "info";

const TONE_TO_VARIANT: Record<
  StatusTone,
  NonNullable<BadgeProps["variant"]>
> = {
  neutral: "secondary",
  accent: "default",
  success: "success",
  warning: "warning",
  danger: "destructive",
  info: "info",
};

export interface StatusBadgeProps extends Omit<BadgeProps, "variant"> {
  /** Semantic console tone mapped onto `@docfabric/ui` Badge variants. */
  tone?: StatusTone;
  /** Optional variant override when an outline or soft accent style is needed. */
  variant?: BadgeProps["variant"];
  /** Renders a subtle status dot before the label. */
  dot?: boolean;
  /** Optional `@docfabric/ui` icon name rendered before the label. */
  icon?: string;
}

/**
 * Unified console status badge backed by `@docfabric/ui` `Badge`.
 * Never uses hardcoded page colors and preserves `whitespace-nowrap`.
 */
export const StatusBadge: React.FC<StatusBadgeProps> = ({
  tone = "neutral",
  variant,
  dot = false,
  icon,
  children,
  className,
  ...props
}) => (
  <Badge
    variant={variant ?? TONE_TO_VARIANT[tone]}
    className={cn("gap-1.5", className)}
    {...props}
  >
    {dot && (
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full bg-current"
      />
    )}
    {icon && <ConsoleIcon name={icon} size={12} />}
    {children}
  </Badge>
);
