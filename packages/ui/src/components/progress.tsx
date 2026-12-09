import * as React from "react";
import { Progress as ProgressPrimitive } from "radix-ui";
import { cn } from "../lib/utils.ts";

function Progress({
  className,
  value = 0,
  max = 100,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  const numericMax = typeof max === "number" && max > 0 ? max : 100;
  const clamped =
    typeof value === "number" && !Number.isNaN(value)
      ? Math.max(0, Math.min(numericMax, value))
      : value;
  const percent =
    typeof clamped === "number" ? (clamped / numericMax) * 100 : 0;

  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={clamped}
      max={numericMax}
      className={cn(
        "relative h-2 w-full overflow-hidden rounded-full bg-primary/20",
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className="h-full w-full flex-1 bg-primary transition-[color,background-color,border-color,opacity,transform] duration-150 ease-out"
        style={{ transform: `translateX(-${100 - percent}%)` }}
      />
    </ProgressPrimitive.Root>
  );
}

export { Progress };
