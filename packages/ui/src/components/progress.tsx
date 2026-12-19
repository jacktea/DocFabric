import * as React from "react";
import { Progress as ProgressPrimitive } from "radix-ui";
import { cn } from "../lib/utils.ts";

interface ProgressProps extends React.ComponentProps<
  typeof ProgressPrimitive.Root
> {
  indeterminate?: boolean;
}

function Progress({
  className,
  value = 0,
  max = 100,
  indeterminate = false,
  ...props
}: ProgressProps) {
  const numericMax = typeof max === "number" && max > 0 ? max : 100;
  const clamped =
    !indeterminate && typeof value === "number" && !Number.isNaN(value)
      ? Math.max(0, Math.min(numericMax, value))
      : indeterminate
        ? null
        : value;
  const percent =
    !indeterminate && typeof clamped === "number"
      ? (clamped / numericMax) * 100
      : 0;

  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      data-indeterminate={indeterminate ? "true" : undefined}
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
        className={cn(
          "h-full bg-primary transition-[color,background-color,border-color,opacity,transform] duration-300 ease-out",
          indeterminate
            ? "animate-progress-indeterminate rounded-full"
            : "w-full flex-1",
        )}
        style={
          indeterminate
            ? undefined
            : { transform: `translateX(-${100 - percent}%)` }
        }
      />
    </ProgressPrimitive.Root>
  );
}

export { Progress };
export type { ProgressProps };
