import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import {
  DayFlag,
  DayPicker,
  SelectionState,
  UI,
  type Matcher,
} from "react-day-picker";
import { zhCN } from "react-day-picker/locale";
import { Icon } from "./Icon.tsx";
import {
  formatIsoDate,
  getTodayIsoDate,
  isIsoDateWithinBounds,
  parseIsoDate,
  resolveCalendarYearBounds,
} from "./datePickerModel.ts";

export interface UiDatePickerProps {
  value?: string;
  onChange?: (value: string) => void;
  min?: string;
  max?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  allowClear?: boolean;
  sizeVariant?: "sm" | "md";
  useUtcToday?: boolean;
  id?: string;
  name?: string;
  "aria-label"?: string;
  className?: string;
}

/**
 * 统一控制台风格的日期选择控件，基于 Radix UI Popover 与 react-day-picker，
 * 复用 `--console-*` 语义色板、`.console-input` / `.console-panel` 样式及 Material 图标。
 */
export function UiDatePicker({
  value = "",
  onChange,
  min,
  max,
  placeholder = "选择日期",
  disabled = false,
  required = false,
  allowClear,
  sizeVariant = "sm",
  useUtcToday = false,
  id,
  name,
  "aria-label": ariaLabel,
  className = "",
}: UiDatePickerProps) {
  const canClear = allowClear ?? !required;
  const selectedDate = React.useMemo(() => parseIsoDate(value), [value]);
  const minDate = React.useMemo(() => parseIsoDate(min), [min]);
  const maxDate = React.useMemo(() => parseIsoDate(max), [max]);
  const todayIso = getTodayIsoDate(useUtcToday);
  const todayDate = React.useMemo(
    () => parseIsoDate(todayIso) ?? new Date(),
    [todayIso],
  );
  const canPickToday = isIsoDateWithinBounds(todayIso, min, max);

  const [open, setOpen] = React.useState(false);
  const [displayMonth, setDisplayMonth] = React.useState<Date>(
    () => selectedDate ?? minDate ?? todayDate,
  );

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled) return;
    if (nextOpen) {
      setDisplayMonth(selectedDate ?? minDate ?? todayDate);
    }
    setOpen(nextOpen);
  };

  const disabledMatchers = React.useMemo<Matcher[]>(() => {
    const matchers: Matcher[] = [];
    if (minDate) matchers.push({ before: minDate });
    if (maxDate) matchers.push({ after: maxDate });
    return matchers;
  }, [minDate, maxDate]);

  const { startMonth, endMonth } = React.useMemo(
    () =>
      resolveCalendarYearBounds({
        selectedDate,
        minDate,
        maxDate,
        todayDate,
      }),
    [selectedDate, minDate, maxDate, todayDate],
  );

  const handleDaySelect = (nextDate: Date | undefined) => {
    if (!nextDate) {
      setOpen(false);
      return;
    }
    const nextIso = formatIsoDate(nextDate);
    if (!isIsoDateWithinBounds(nextIso, min, max)) return;
    onChange?.(nextIso);
    setOpen(false);
  };

  const handleSelectToday = () => {
    if (!canPickToday) return;
    onChange?.(todayIso);
    setDisplayMonth(todayDate);
    setOpen(false);
  };

  const handleClear = () => {
    if (!canClear || !value) return;
    onChange?.("");
    setOpen(false);
  };

  const displayText = selectedDate ? formatIsoDate(selectedDate) : value;

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      {name ? (
        <input type="hidden" name={name} value={value} disabled={disabled} />
      ) : null}
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          id={id}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-required={required || undefined}
          className={`console-input flex w-full items-center justify-between gap-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--console-surface)] ${
            sizeVariant === "sm"
              ? "min-h-8 rounded-md px-2 py-1 text-xs"
              : "min-h-9 px-3 py-1 text-[13px]"
          } ${
            disabled
              ? "cursor-not-allowed opacity-60"
              : "cursor-pointer hover:border-[var(--console-control-line)]"
          } ${className}`}
        >
          <span
            className={`min-w-0 flex-1 truncate tabular-nums ${
              displayText
                ? "text-[var(--console-ink)]"
                : "text-[var(--console-muted)]"
            }`}
          >
            {displayText || placeholder}
          </span>
          <Icon
            name="calendar_today"
            size={sizeVariant === "sm" ? 14 : 15}
            className="console-muted shrink-0"
          />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="console-palette console-panel z-50 w-auto p-3 text-[var(--console-ink)] shadow-lg outline-none"
        >
          <DayPicker
            mode="single"
            locale={zhCN}
            weekStartsOn={1}
            showOutsideDays
            captionLayout="dropdown"
            navLayout="around"
            startMonth={startMonth}
            endMonth={endMonth}
            month={displayMonth}
            onMonthChange={setDisplayMonth}
            selected={selectedDate}
            today={todayDate}
            disabled={disabledMatchers}
            onSelect={handleDaySelect}
            components={{
              Chevron: ({ orientation, className: iconClassName }) => {
                const iconName =
                  orientation === "left"
                    ? "chevron_left"
                    : orientation === "right"
                      ? "chevron_right"
                      : orientation === "up"
                        ? "expand_less"
                        : "expand_more";
                return (
                  <Icon
                    name={iconName}
                    size={16}
                    className={iconClassName ?? ""}
                  />
                );
              },
            }}
            classNames={{
              [UI.Months]: "relative",
              [UI.Month]: "relative space-y-2.5",
              [UI.MonthCaption]: "flex h-8 items-center justify-center px-8",
              [UI.Dropdowns]: "inline-flex items-center gap-1.5",
              [UI.DropdownRoot]: "relative inline-flex items-center",
              [UI.Dropdown]:
                "peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0",
              [UI.CaptionLabel]:
                "inline-flex h-7 items-center gap-0.5 rounded-md border border-[var(--console-line)] bg-[var(--console-surface)] px-2 text-xs font-medium text-[var(--console-ink)] transition-colors peer-hover:bg-[var(--console-hover)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--console-accent)]",
              [UI.PreviousMonthButton]:
                "absolute left-0 top-0 inline-flex h-8 w-8 items-center justify-center rounded-md border border-transparent text-[var(--console-secondary)] transition-colors hover:bg-[var(--console-hover)] hover:text-[var(--console-ink)] aria-disabled:pointer-events-none aria-disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)]",
              [UI.NextMonthButton]:
                "absolute right-0 top-0 inline-flex h-8 w-8 items-center justify-center rounded-md border border-transparent text-[var(--console-secondary)] transition-colors hover:bg-[var(--console-hover)] hover:text-[var(--console-ink)] aria-disabled:pointer-events-none aria-disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)]",
              [UI.MonthGrid]: "w-full border-collapse",
              [UI.Weekdays]: "flex",
              [UI.Weekday]:
                "w-8 pb-1 text-center text-[11px] font-medium text-[var(--console-muted)]",
              [UI.Weeks]: "flex flex-col gap-0.5",
              [UI.Week]: "flex w-full",
              [UI.Day]: "h-8 w-8 p-0 text-center text-xs",
              [UI.DayButton]:
                "inline-flex h-8 w-8 items-center justify-center rounded-md text-xs tabular-nums text-[var(--console-ink)] transition-colors hover:bg-[var(--console-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--console-accent)]",
              [DayFlag.today]:
                "[&>button]:border [&>button]:border-[var(--console-accent)] [&>button]:font-semibold [&>button]:text-[var(--console-accent)]",
              [DayFlag.outside]:
                "[&>button]:text-[var(--console-muted)] [&>button]:opacity-45",
              [DayFlag.disabled]:
                "[&>button]:pointer-events-none [&>button]:text-[var(--console-muted)] [&>button]:opacity-30",
              [SelectionState.selected]:
                "[&>button]:border-transparent [&>button]:bg-[var(--console-accent)] [&>button]:font-medium [&>button]:text-[var(--console-on-accent)] [&>button]:hover:bg-[var(--console-accent-strong)]",
            }}
          />
          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--console-line)] pt-2 text-xs">
            <span className="console-muted tabular-nums text-[11px]">
              {displayText || (useUtcToday ? "UTC 日期" : "未选择")}
            </span>
            <div className="flex items-center gap-1.5">
              {canClear && (
                <button
                  type="button"
                  disabled={!value}
                  onClick={handleClear}
                  className="rounded-md px-2 py-1 text-xs text-[var(--console-muted)] transition-colors hover:bg-[var(--console-hover)] hover:text-[var(--console-ink)] disabled:pointer-events-none disabled:opacity-40"
                >
                  清除
                </button>
              )}
              <button
                type="button"
                disabled={!canPickToday}
                onClick={handleSelectToday}
                className="rounded-md px-2 py-1 text-xs font-medium text-[var(--console-accent)] transition-colors hover:bg-[var(--console-selected)] disabled:pointer-events-none disabled:opacity-40"
              >
                今天
              </button>
            </div>
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
