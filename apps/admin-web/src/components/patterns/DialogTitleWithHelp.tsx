import * as React from "react";
import { DialogTitle } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import { HelpTip } from "./HelpTip.tsx";

export interface DialogTitleWithHelpProps {
  children: React.ReactNode;
  /** Secondary explanation revealed by the "?" trigger. */
  help: React.ReactNode;
  /** Accessible name of the help trigger button. */
  helpLabel?: string;
  side?: "top" | "right" | "bottom" | "left";
  className?: string;
  titleClassName?: string;
  helpClassName?: string;
  id?: string;
}

/**
 * Dialog title with a compact "?" help affordance.
 *
 * The trigger stays outside the heading element, so the dialog's accessible
 * name remains the title text; the explanation lives in the tooltip instead of
 * occupying header height.
 */
export function DialogTitleWithHelp({
  children,
  help,
  helpLabel,
  side = "bottom",
  className,
  titleClassName,
  helpClassName,
  id,
}: DialogTitleWithHelpProps) {
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <DialogTitle id={id} className={titleClassName}>
        {children}
      </DialogTitle>
      <HelpTip
        label={helpLabel}
        side={side}
        content={help}
        className={helpClassName}
      />
    </div>
  );
}
