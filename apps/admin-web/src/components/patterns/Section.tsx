import * as React from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";

export interface SectionProps {
  /** Optional explicit DOM id for the section heading (used for aria-labelledby). */
  id?: string;
  title?: React.ReactNode;
  description?: React.ReactNode;
  headingLevel?: "h2" | "h3";
  /** Optional actions slot rendered at the top-right of the section header. */
  actions?: React.ReactNode;
  /** Optional footer slot rendered below content with a subtle top border. */
  footer?: React.ReactNode;
  /** Explicit accessible landmark label when no visible title is rendered. */
  ariaLabel?: string;
  /** Visual surface emphasis for primary vs informational sections. */
  variant?: "default" | "muted" | "flush";
  className?: string;
  contentClassName?: string;
  children: React.ReactNode;
}

/**
 * Unified console card section built on `@docfabric/ui` `Card`.
 * Exposes a `<section>` landmark named by its heading (`aria-labelledby`).
 */
export const Section: React.FC<SectionProps> = ({
  id,
  title,
  description,
  headingLevel = "h2",
  actions,
  footer,
  ariaLabel,
  variant = "default",
  className,
  contentClassName,
  children,
}) => {
  const generatedId = React.useId();
  const headingId = id ?? `${generatedId}-heading`;
  const HeadingTag = headingLevel;
  const hasHeader = Boolean(title || description || actions);

  return (
    <section
      aria-labelledby={title ? headingId : undefined}
      aria-label={!title ? ariaLabel : undefined}
      className="min-w-0"
    >
      <Card
        className={cn(
          "gap-0 overflow-hidden py-0 shadow-xs",
          variant === "muted" && "bg-muted/35",
          className,
        )}
      >
        {hasHeader && (
          <CardHeader
            className={cn(
              "flex flex-col gap-1.5 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4 sm:px-5",
              variant === "flush" && "border-b border-border",
            )}
          >
            {(title || description) && (
              <div className="min-w-0 flex-1 space-y-1">
                {title && (
                  <CardTitle>
                    <HeadingTag
                      id={headingId}
                      className="text-base font-semibold"
                    >
                      {title}
                    </HeadingTag>
                  </CardTitle>
                )}
                {description && (
                  <CardDescription>{description}</CardDescription>
                )}
              </div>
            )}
            {actions && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 sm:max-w-[55%] sm:shrink-0 sm:justify-end">
                {actions}
              </div>
            )}
          </CardHeader>
        )}

        <CardContent
          className={cn(
            variant === "flush"
              ? "px-0 py-0"
              : hasHeader
                ? "px-4 pt-1 pb-5 sm:px-5"
                : "px-4 py-4 sm:px-5",
            contentClassName,
          )}
        >
          {children}
        </CardContent>

        {footer && (
          <CardFooter className="border-t border-border px-4 py-3 sm:px-5">
            {footer}
          </CardFooter>
        )}
      </Card>
    </section>
  );
};
