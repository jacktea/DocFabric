import * as React from "react";
import {
  Select as UiBaseSelect,
  SelectContent as UiBaseSelectContent,
  SelectGroup as UiBaseSelectGroup,
  SelectItem as UiBaseSelectItem,
  SelectLabel as UiBaseSelectLabel,
  SelectSeparator as UiBaseSelectSeparator,
  SelectTrigger as UiBaseSelectTrigger,
  SelectValue as UiBaseSelectValue,
} from "@docfabric/ui/components/select";

/**
 * @deprecated Legacy Select compatibility adapter (P2-T055).
 * Delegates directly to `@docfabric/ui` Radix Select without direct Radix imports.
 * Scheduled for retirement across P2-T057..P2-T065 and removal in P2-T066.
 */
const EMPTY_VALUE_SENTINEL = "__EMPTY_SELECT_VALUE__";

export const Select = UiBaseSelect;
export const SelectGroup = UiBaseSelectGroup;
export const SelectValue = UiBaseSelectValue;

export interface SelectTriggerProps extends Omit<
  React.ComponentPropsWithoutRef<typeof UiBaseSelectTrigger>,
  "size"
> {
  sizeVariant?: "sm" | "md";
}

export const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof UiBaseSelectTrigger>,
  SelectTriggerProps
>(({ className = "", children, sizeVariant = "sm", ...props }, ref) => (
  <UiBaseSelectTrigger
    ref={ref}
    size={sizeVariant === "sm" ? "sm" : "default"}
    className={`console-input w-full ${
      sizeVariant === "sm"
        ? "min-h-8 px-2 py-1 text-xs"
        : "min-h-9 px-3 py-1 text-[13px]"
    } ${className}`}
    {...props}
  >
    <div className="flex-1 truncate text-left">{children}</div>
  </UiBaseSelectTrigger>
));
SelectTrigger.displayName = "LegacyCompatSelectTrigger";

export const SelectContent = React.forwardRef<
  React.ElementRef<typeof UiBaseSelectContent>,
  React.ComponentPropsWithoutRef<typeof UiBaseSelectContent>
>(({ className = "", children, position = "popper", ...props }, ref) => (
  <UiBaseSelectContent
    ref={ref}
    position={position}
    className={`console-palette console-panel max-h-80 p-1 ${className}`}
    {...props}
  >
    {children}
  </UiBaseSelectContent>
));
SelectContent.displayName = "LegacyCompatSelectContent";

export const SelectLabel = React.forwardRef<
  React.ElementRef<typeof UiBaseSelectLabel>,
  React.ComponentPropsWithoutRef<typeof UiBaseSelectLabel>
>(({ className = "", ...props }, ref) => (
  <UiBaseSelectLabel
    ref={ref}
    className={`console-muted px-2 py-1 text-xs font-medium ${className}`}
    {...props}
  />
));
SelectLabel.displayName = "LegacyCompatSelectLabel";

export const SelectItem = React.forwardRef<
  React.ElementRef<typeof UiBaseSelectItem>,
  React.ComponentPropsWithoutRef<typeof UiBaseSelectItem>
>(({ className = "", children, ...props }, ref) => (
  <UiBaseSelectItem
    ref={ref}
    className={`min-h-8 rounded-md text-[13px] ${className}`}
    {...props}
  >
    {children}
  </UiBaseSelectItem>
));
SelectItem.displayName = "LegacyCompatSelectItem";

export const SelectSeparator = React.forwardRef<
  React.ElementRef<typeof UiBaseSelectSeparator>,
  React.ComponentPropsWithoutRef<typeof UiBaseSelectSeparator>
>(({ className = "", ...props }, ref) => (
  <UiBaseSelectSeparator ref={ref} className={className} {...props} />
));
SelectSeparator.displayName = "LegacyCompatSelectSeparator";

/**
 * 开箱即用的通用 Select 兼容包装（过渡期保留，P2-T066 清退）。
 */
export interface UiSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface UiSelectProps {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  onValueChange?: (value: string) => void;
  options?: UiSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  contentClassName?: string;
  sizeVariant?: "sm" | "md";
  id?: string;
  name?: string;
  "aria-label"?: string;
  children?: React.ReactNode;
}

export function UiSelect({
  value,
  defaultValue,
  onChange,
  onValueChange,
  options,
  placeholder,
  disabled,
  className,
  triggerClassName = "",
  contentClassName = "",
  sizeVariant = "sm",
  id,
  name,
  "aria-label": ariaLabel,
  children,
}: UiSelectProps) {
  const handleValueChange = (val: string) => {
    const realVal = val === EMPTY_VALUE_SENTINEL ? "" : val;
    onChange?.(realVal);
    onValueChange?.(realVal);
  };

  const internalValue =
    value !== undefined
      ? value === ""
        ? EMPTY_VALUE_SENTINEL
        : value
      : undefined;

  const internalDefaultValue =
    defaultValue !== undefined
      ? defaultValue === ""
        ? EMPTY_VALUE_SENTINEL
        : defaultValue
      : undefined;

  return (
    <Select
      value={internalValue}
      defaultValue={internalDefaultValue}
      onValueChange={handleValueChange}
      disabled={disabled}
      name={name}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        sizeVariant={sizeVariant}
        className={`${triggerClassName} ${className || ""}`}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className={contentClassName}>
        {options
          ? options.map((opt) => (
              <SelectItem
                key={opt.value}
                value={opt.value === "" ? EMPTY_VALUE_SENTINEL : opt.value}
                disabled={opt.disabled}
              >
                {opt.label}
              </SelectItem>
            ))
          : children}
      </SelectContent>
    </Select>
  );
}
