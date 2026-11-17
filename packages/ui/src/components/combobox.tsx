import * as React from "react";
import {
  CheckIcon,
  ChevronsUpDownIcon,
  Loader2Icon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { cn } from "../lib/utils.ts";
import { Input } from "./input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";
import { ScrollArea } from "./scroll-area.tsx";

export interface ComboboxOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
  keywords?: string[];
}

export function filterComboboxOptions(
  options: readonly ComboboxOption[],
  query: string,
): ComboboxOption[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [...options];
  return options.filter((opt) => {
    if (opt.label.toLowerCase().includes(trimmed)) return true;
    if (opt.value.toLowerCase().includes(trimmed)) return true;
    if (opt.description?.toLowerCase().includes(trimmed)) return true;
    if (opt.keywords?.some((kw) => kw.toLowerCase().includes(trimmed))) {
      return true;
    }
    return false;
  });
}

export function moveComboboxHighlightIndex(
  options: readonly ComboboxOption[],
  currentIndex: number,
  direction: 1 | -1,
): number {
  if (!options.length) return -1;
  const total = options.length;
  let index = currentIndex;
  for (let step = 0; step < total; step += 1) {
    index =
      index < 0
        ? direction > 0
          ? 0
          : total - 1
        : (index + direction + total) % total;
    if (!options[index]?.disabled) return index;
  }
  return -1;
}

export interface ComboboxProps {
  options: ComboboxOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  allowClear?: boolean;
  clearLabel?: string;
  disabled?: boolean;
  loading?: boolean;
  invalid?: boolean;
  size?: "default" | "sm";
  id?: string;
  name?: string;
  required?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  className?: string;
  contentClassName?: string;
  align?: "start" | "center" | "end";
}

function Combobox({
  options,
  value: controlledValue,
  defaultValue = "",
  onValueChange,
  placeholder = "请选择…",
  searchPlaceholder = "搜索选项…",
  emptyText = "未找到匹配选项",
  allowClear = false,
  clearLabel = "清除已选值",
  disabled = false,
  loading = false,
  invalid = false,
  size = "default",
  id,
  name,
  required = false,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  className,
  contentClassName,
  align = "start",
}: ComboboxProps) {
  const [uncontrolledValue, setUncontrolledValue] =
    React.useState(defaultValue);
  const currentValue =
    controlledValue !== undefined ? controlledValue : uncontrolledValue;

  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [highlightIndex, setHighlightIndex] = React.useState(-1);

  const listboxId = React.useId();
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);

  const selectedOption = React.useMemo(
    () => options.find((opt) => opt.value === currentValue),
    [options, currentValue],
  );

  const filteredOptions = React.useMemo(
    () => filterComboboxOptions(options, query),
    [options, query],
  );

  React.useEffect(() => {
    if (!open) {
      setQuery("");
      setHighlightIndex(-1);
      return;
    }
    const selectedIdx = filteredOptions.findIndex(
      (opt) => opt.value === currentValue && !opt.disabled,
    );
    if (selectedIdx >= 0) {
      setHighlightIndex(selectedIdx);
    } else {
      setHighlightIndex(moveComboboxHighlightIndex(filteredOptions, -1, 1));
    }
  }, [open, filteredOptions, currentValue]);

  const commitValue = (nextValue: string) => {
    if (controlledValue === undefined) {
      setUncontrolledValue(nextValue);
    }
    onValueChange?.(nextValue);
  };

  const selectOption = (option: ComboboxOption) => {
    if (option.disabled) return;
    commitValue(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleClear = () => {
    if (disabled || loading) return;
    commitValue("");
    triggerRef.current?.focus();
  };

  const isDisabled = disabled || loading;
  const activeOption =
    highlightIndex >= 0 ? filteredOptions[highlightIndex] : undefined;
  const activeOptionId = activeOption
    ? `${listboxId}-opt-${highlightIndex}`
    : undefined;

  const handleSearchKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightIndex((prev) =>
        moveComboboxHighlightIndex(filteredOptions, prev, 1),
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightIndex((prev) =>
        moveComboboxHighlightIndex(filteredOptions, prev, -1),
      );
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setHighlightIndex(moveComboboxHighlightIndex(filteredOptions, -1, 1));
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      setHighlightIndex(moveComboboxHighlightIndex(filteredOptions, -1, -1));
      return;
    }
    if (event.key === "Enter" && activeOption && !activeOption.disabled) {
      event.preventDefault();
      selectOption(activeOption);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (isDisabled) return;
        setOpen(nextOpen);
      }}
    >
      {name ? (
        <input
          type="hidden"
          name={name}
          value={currentValue}
          disabled={disabled}
        />
      ) : null}
      <div className={cn("relative flex w-full items-center", className)}>
        <PopoverTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            id={id}
            role="combobox"
            data-slot="combobox-trigger"
            data-size={size}
            disabled={isDisabled}
            aria-expanded={open}
            aria-haspopup="listbox"
            aria-controls={open ? listboxId : undefined}
            aria-required={required || undefined}
            aria-invalid={invalid || undefined}
            aria-busy={loading || undefined}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            aria-describedby={ariaDescribedBy}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-lg border border-input bg-surface text-left text-foreground shadow-xs transition-[color,box-shadow,border-color] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/20",
              size === "sm"
                ? "h-8 px-2.5 py-1 text-xs"
                : "h-9 px-3 py-1.5 text-[13px]",
              allowClear && currentValue && !isDisabled ? "pr-14" : "pr-3",
            )}
          >
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                selectedOption ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {selectedOption ? selectedOption.label : placeholder}
            </span>
            {loading ? (
              <Loader2Icon
                className="size-4 shrink-0 animate-spin text-muted-foreground"
                aria-hidden="true"
              />
            ) : (
              <ChevronsUpDownIcon
                className="size-4 shrink-0 text-muted-foreground opacity-70"
                aria-hidden="true"
              />
            )}
          </button>
        </PopoverTrigger>
        {allowClear && currentValue && !isDisabled && (
          <button
            type="button"
            aria-label={clearLabel}
            data-slot="combobox-clear"
            onClick={handleClear}
            className="absolute right-8 inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <XIcon className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      <PopoverContent
        align={align}
        sideOffset={6}
        className={cn(
          "w-[var(--radix-popover-trigger-width)] min-w-60 p-1.5",
          contentClassName,
        )}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchInputRef.current?.focus();
        }}
        data-slot="combobox-content"
      >
        <div className="relative mb-1.5 flex items-center">
          <SearchIcon
            className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={searchInputRef}
            size="sm"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            className="pl-8"
          />
        </div>
        <ScrollArea className="max-h-60">
          <div
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel ?? placeholder}
            className="space-y-0.5 p-0.5"
          >
            {filteredOptions.length === 0 ? (
              <div
                className="px-2.5 py-4 text-center text-xs text-muted-foreground"
                data-slot="combobox-empty"
              >
                {emptyText}
              </div>
            ) : (
              filteredOptions.map((option, index) => {
                const isSelected = option.value === currentValue;
                const isHighlighted = index === highlightIndex;
                return (
                  <button
                    key={option.value}
                    id={`${listboxId}-opt-${index}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={option.disabled || undefined}
                    disabled={option.disabled}
                    data-highlighted={isHighlighted ? "true" : undefined}
                    onMouseEnter={() => {
                      if (!option.disabled) setHighlightIndex(index);
                    }}
                    onClick={() => selectOption(option)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors outline-none",
                      option.disabled
                        ? "cursor-not-allowed opacity-45"
                        : "cursor-pointer",
                      isHighlighted && !option.disabled
                        ? "bg-accent text-accent-foreground"
                        : "text-foreground hover:bg-secondary",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {option.label}
                      </span>
                      {option.description ? (
                        <span className="block truncate text-xs text-muted-foreground">
                          {option.description}
                        </span>
                      ) : null}
                    </span>
                    <CheckIcon
                      className={cn(
                        "size-4 shrink-0 text-primary transition-opacity",
                        isSelected ? "opacity-100" : "opacity-0",
                      )}
                      aria-hidden="true"
                    />
                  </button>
                );
              })
            )}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

export { Combobox };
