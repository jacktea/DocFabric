import * as React from "react";
import {
  Button,
  Card,
  CardContent,
  ConsoleIcon,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";

const EMPTY_SELECT_SENTINEL = "__EMPTY_FILTER_OPTION__";

export interface FilterToolbarSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface FilterToolbarSelectFilter {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly FilterToolbarSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export interface FilterToolbarProps {
  /** Controlled search keyword. */
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  /** Optional explicit submit callback; when omitted, live `onSearchChange` applies. */
  onSearchSubmit?: () => void;
  /** Optional explicit clear callback; defaults to `onSearchChange("")`. */
  onSearchClear?: () => void;
  searchInputRef?: React.Ref<HTMLInputElement>;
  searchInputTestId?: string;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  submitLabel?: string;
  /** Declarative select filters using `@docfabric/ui` `Select`. */
  filters?: readonly FilterToolbarSelectFilter[];
  /** Custom filter controls slot rendered after declarative selects. */
  extraFilters?: React.ReactNode;
  /** Indicates active conditions; shows reset button when `onReset` is provided. */
  hasActiveFilters?: boolean;
  onReset?: () => void;
  resetLabel?: string;
  /** Optional right-side note (e.g. server sort notice or masked cursor scope). */
  trailing?: React.ReactNode;
  /** Optional warning/explanation displayed when filters are disabled in cursor mode. */
  notice?: React.ReactNode;
  disabled?: boolean;
  /** Visual container mode: compact bordered card (default) or borderless flush bar for split workspaces. */
  variant?: "card" | "flush";
  className?: string;
}

/**
 * Unified list filter & search toolbar built on `@docfabric/ui` `Input`, `Select`, and `Button`.
 * Protects Chinese IME composition during `Escape` clear and avoids fake partial-page filtering.
 */
export const FilterToolbar: React.FC<FilterToolbarProps> = ({
  searchValue,
  onSearchChange,
  onSearchSubmit,
  onSearchClear,
  searchInputRef,
  searchInputTestId,
  searchPlaceholder = "搜索…",
  searchAriaLabel = "筛选关键词",
  submitLabel = "搜索",
  filters = [],
  extraFilters,
  hasActiveFilters = false,
  onReset,
  resetLabel = "重置筛选",
  trailing,
  notice,
  disabled = false,
  variant = "card",
  className,
}) => {
  const showSearch = onSearchChange !== undefined;
  const triggerClear = () => {
    if (onSearchClear) {
      onSearchClear();
    } else {
      onSearchChange?.("");
    }
  };

  const renderSearchInput = () => (
    <div className="relative min-w-[200px] flex-1">
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground"
      >
        <ConsoleIcon name="search" size={16} />
      </span>
      <Input
        ref={searchInputRef}
        data-testid={searchInputTestId}
        size="sm"
        value={searchValue ?? ""}
        disabled={disabled}
        placeholder={searchPlaceholder}
        aria-label={searchAriaLabel}
        className={cn("pl-9", searchValue ? "pr-8" : undefined)}
        onChange={(event) => onSearchChange?.(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            !event.nativeEvent.isComposing &&
            searchValue
          ) {
            event.stopPropagation();
            triggerClear();
          }
        }}
      />
      {searchValue && !disabled && (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="清空筛选输入"
          className="absolute top-1 right-1"
          onClick={triggerClear}
        >
          <ConsoleIcon name="close" size={14} />
        </Button>
      )}
    </div>
  );

  const innerContent = (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {showSearch &&
          (onSearchSubmit ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                onSearchSubmit();
              }}
              className="flex min-w-[220px] flex-1 items-center gap-2"
            >
              {renderSearchInput()}
              <Button type="submit" size="sm" disabled={disabled}>
                {submitLabel}
              </Button>
            </form>
          ) : (
            renderSearchInput()
          ))}

        {filters.map((filter) => {
          const internalValue =
            filter.value === "" ? EMPTY_SELECT_SENTINEL : filter.value;
          return (
            <Select
              key={filter.id}
              value={internalValue}
              disabled={disabled || filter.disabled}
              onValueChange={(nextValue) =>
                filter.onChange(
                  nextValue === EMPTY_SELECT_SENTINEL ? "" : nextValue,
                )
              }
            >
              <SelectTrigger
                id={filter.id}
                size="sm"
                aria-label={filter.label}
                className={cn("min-w-[132px]", filter.className)}
              >
                <SelectValue placeholder={filter.placeholder ?? filter.label} />
              </SelectTrigger>
              <SelectContent>
                {filter.options.map((opt) => (
                  <SelectItem
                    key={opt.value}
                    value={opt.value === "" ? EMPTY_SELECT_SENTINEL : opt.value}
                    disabled={opt.disabled}
                  >
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        })}

        {extraFilters}

        {hasActiveFilters && onReset && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={onReset}
          >
            {resetLabel}
          </Button>
        )}

        {trailing && (
          <div className="ml-auto text-xs text-muted-foreground">
            {trailing}
          </div>
        )}
      </div>

      {notice && (
        <p className="text-xs text-muted-foreground leading-relaxed">
          {notice}
        </p>
      )}
    </div>
  );

  if (variant === "flush") {
    return (
      <div
        data-filter-toolbar=""
        className={cn(
          "border-b border-border bg-surface/65 px-4 py-2",
          className,
        )}
      >
        {innerContent}
      </div>
    );
  }

  return (
    <Card
      data-filter-toolbar=""
      className={cn("gap-0 rounded-lg py-0 shadow-none", className)}
    >
      <CardContent className="px-3 py-2">{innerContent}</CardContent>
    </Card>
  );
};
