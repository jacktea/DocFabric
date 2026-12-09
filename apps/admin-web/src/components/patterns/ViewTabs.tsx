import { Button, ConsoleIcon } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";

export interface ViewTabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: string;
  /** Optional compact count; `null` renders neutral `—` without fabricating `0`. */
  count?: number | null;
  disabled?: boolean;
  disabledReason?: string;
  disabledLabel?: string;
  testId?: string;
}

export interface ViewTabsProps<T extends string = string> {
  ariaLabel: string;
  items: readonly ViewTabItem<T>[];
  activeView: T;
  onChange: (view: T) => void;
  className?: string;
  "data-testid"?: string;
}

/**
 * Connected segmented switcher (`13px`) for in-page list sub-views (e.g.
 * "列表 / 回收站", "全部 / 我的 / 待审"). Route-level detail tabs remain on `DetailTabs`.
 */
export function ViewTabs<T extends string = string>({
  ariaLabel,
  items,
  activeView,
  onChange,
  className,
  "data-testid": dataTestId,
}: ViewTabsProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-view-tabs=""
      data-testid={dataTestId}
      className={cn(
        "inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5",
        className,
      )}
    >
      {items.map((item) => {
        const active = activeView === item.id;
        return (
          <Button
            key={item.id}
            type="button"
            size="sm"
            variant="ghost"
            disabled={item.disabled}
            aria-pressed={active}
            title={item.disabled ? item.disabledReason : undefined}
            data-testid={item.testId}
            onClick={() => onChange(item.id)}
            className={cn(
              "h-7 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap",
              active
                ? "bg-surface text-foreground shadow-xs hover:bg-surface hover:text-foreground"
                : "text-muted-foreground hover:bg-surface/60 hover:text-foreground",
            )}
          >
            {item.icon && <ConsoleIcon name={item.icon} size={14} />}
            <span>{item.label}</span>
            {item.disabled && item.disabledLabel ? (
              <span className="rounded bg-background/70 px-1.5 py-0.5 text-xs leading-none text-muted-foreground">
                {item.disabledLabel}
              </span>
            ) : item.count !== undefined ? (
              <span
                className={cn(
                  "rounded px-1.5 py-0.5 text-xs leading-none tabular-nums",
                  active
                    ? "bg-accent text-accent-foreground"
                    : "bg-background/70 text-muted-foreground",
                )}
              >
                {item.count === null ? "—" : item.count}
              </span>
            ) : null}
          </Button>
        );
      })}
    </div>
  );
}
