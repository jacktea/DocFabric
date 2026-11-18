import * as React from "react";
import { CalendarIcon } from "lucide-react";
import { type Matcher } from "react-day-picker";
import { zhCN } from "react-day-picker/locale";
import { cn } from "../lib/utils.ts";
import { Button } from "./button.tsx";
import { Calendar } from "./calendar.tsx";
import {
  formatIsoDate,
  getTodayIsoDate,
  isIsoDateWithinBounds,
  parseIsoDate,
  resolveCalendarYearBounds,
} from "./date-picker-model.ts";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";

export interface DatePickerProps {
  value?: string;
  onChange?: (value: string) => void;
  min?: string;
  max?: string;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  invalid?: boolean;
  allowClear?: boolean;
  size?: "default" | "sm";
  useUtcToday?: boolean;
  id?: string;
  name?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  className?: string;
}

function DatePicker({
  value = "",
  onChange,
  min,
  max,
  placeholder = "选择日期",
  disabled = false,
  readOnly = false,
  required = false,
  invalid = false,
  allowClear,
  size = "default",
  useUtcToday = false,
  id,
  name,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  className,
}: DatePickerProps) {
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
  const triggerRef = React.useRef<HTMLButtonElement>(null);

  const [open, setOpen] = React.useState(false);
  const [displayMonth, setDisplayMonth] = React.useState<Date>(
    () => selectedDate ?? minDate ?? todayDate,
  );

  const isLocked = disabled || readOnly;

  const handleOpenChange = (nextOpen: boolean) => {
    if (isLocked) return;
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
    triggerRef.current?.focus();
  };

  const handleSelectToday = () => {
    if (!canPickToday) return;
    onChange?.(todayIso);
    setDisplayMonth(todayDate);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleClear = () => {
    if (!canClear || !value || isLocked) return;
    onChange?.("");
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) => {
    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      canClear &&
      value &&
      !isLocked
    ) {
      event.preventDefault();
      onChange?.("");
    }
  };

  const displayText = selectedDate ? formatIsoDate(selectedDate) : value;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {name ? (
        <input type="hidden" name={name} value={value} disabled={disabled} />
      ) : null}
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          id={id}
          data-slot="date-picker-trigger"
          data-size={size}
          disabled={disabled}
          aria-readonly={readOnly || undefined}
          aria-label={
            ariaLabel ? `${ariaLabel} ${displayText || placeholder}` : undefined
          }
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          aria-invalid={invalid || undefined}
          onKeyDown={handleTriggerKeyDown}
          className={cn(
            "flex w-full items-center justify-between gap-2 rounded-lg border border-input bg-surface text-left text-foreground shadow-xs transition-[color,box-shadow,border-color] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/20",
            size === "sm"
              ? "h-8 px-2.5 py-1 text-xs"
              : "h-9 px-3 py-1.5 text-[13px]",
            disabled
              ? "cursor-not-allowed opacity-50"
              : readOnly
                ? "cursor-default bg-muted/50"
                : "cursor-pointer hover:border-ring/60",
            className,
          )}
        >
          <span
            className={cn(
              "min-w-0 flex-1 truncate tabular-nums",
              displayText ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {displayText || placeholder}
          </span>
          <CalendarIcon
            className={cn(
              "shrink-0 text-muted-foreground",
              size === "sm" ? "size-3.5" : "size-4",
            )}
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={8}
        className="w-auto p-3"
        data-slot="date-picker-content"
      >
        <Calendar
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
          className="p-0"
        />
        <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border pt-2 text-xs">
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {displayText || (useUtcToday ? "UTC 日期" : "未选择")}
          </span>
          <div className="flex items-center gap-1.5">
            {canClear && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!value || isLocked}
                onClick={handleClear}
              >
                清除
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={!canPickToday || isLocked}
              onClick={handleSelectToday}
            >
              今天
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export { DatePicker };
