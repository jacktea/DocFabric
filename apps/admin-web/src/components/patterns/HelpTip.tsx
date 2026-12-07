import * as React from "react";
import {
  Button,
  ConsoleIcon,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";

export interface HelpTipProps {
  /** Secondary explanation revealed by the "?" trigger. */
  content: React.ReactNode;
  /** Accessible name of the trigger button. */
  label?: string;
  side?: "top" | "right" | "bottom" | "left";
  className?: string;
  contentClassName?: string;
}

/**
 * Compact "?" affordance for secondary explanation copy that should not take
 * permanent space in headers or footers.
 *
 * The trigger is a real button, so keyboard users reach it by Tab and the tip
 * opens on focus as well as hover; Radix also wires the body as the trigger's
 * accessible description.
 */
export function HelpTip({
  content,
  label = "查看说明",
  side = "top",
  className,
  contentClassName,
}: HelpTipProps) {
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            data-dialog-help-tip="true"
            className={cn(
              "shrink-0 rounded-full text-muted-foreground hover:text-foreground",
              className,
            )}
          >
            <ConsoleIcon name="help_outline" size={14} className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent
          side={side}
          className={cn(
            "max-w-xs px-3 py-2 text-xs leading-relaxed",
            contentClassName,
          )}
        >
          {content}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
