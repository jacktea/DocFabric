import * as React from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Icon } from "./Icon.tsx";

const EMPTY_VALUE_SENTINEL = "__EMPTY_SELECT_VALUE__";

export const Select = SelectPrimitive.Root;
export const SelectGroup = SelectPrimitive.Group;
export const SelectValue = SelectPrimitive.Value;

export interface SelectTriggerProps
  extends React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger> {
  sizeVariant?: "sm" | "md";
}

export const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Trigger>,
  SelectTriggerProps
>(({ className = "", children, sizeVariant = "sm", ...props }, ref) => (
  <SelectPrimitive.Trigger
    ref={ref}
    className={`flex w-full items-center justify-between rounded-md border border-slate-300 bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50 transition-colors ${
      sizeVariant === "sm"
        ? "h-8 px-2.5 py-1 text-xs"
        : "h-9 px-3 py-1.5 text-sm"
    } ${className}`}
    {...props}
  >
    <div className="flex-1 truncate text-left">{children}</div>
    <SelectPrimitive.Icon asChild>
      <Icon
        name="expand_more"
        size={16}
        className="text-slate-400 shrink-0 ml-1.5"
      />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
));
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName;

export const SelectContent = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className = "", children, position = "popper", ...props }, ref) => (
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      ref={ref}
      className={`relative z-50 min-w-[8rem] max-h-80 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 text-slate-700 shadow-lg data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 ${
        position === "popper"
          ? "data-[side=bottom]:translate-y-1 data-[side=top]:-translate-y-1"
          : ""
      } ${className}`}
      position={position}
      {...props}
    >
      <SelectPrimitive.Viewport
        className={
          position === "popper"
            ? "h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)]"
            : ""
        }
      >
        {children}
      </SelectPrimitive.Viewport>
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
));
SelectContent.displayName = SelectPrimitive.Content.displayName;

export const SelectLabel = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Label>
>(({ className = "", ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={`px-2 py-1.5 text-[11px] font-semibold text-slate-500 ${className}`}
    {...props}
  />
));
SelectLabel.displayName = SelectPrimitive.Label.displayName;

export const SelectItem = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item>
>(({ className = "", children, ...props }, ref) => (
  <SelectPrimitive.Item
    ref={ref}
    className={`relative flex w-full cursor-pointer select-none items-center rounded-md py-1.5 pl-2 pr-7 text-xs text-slate-700 outline-none hover:bg-slate-100 hover:text-slate-900 focus:bg-brand-50 focus:text-brand-900 data-[disabled]:pointer-events-none data-[disabled]:opacity-40 transition-colors ${className}`}
    {...props}
  >
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    <span className="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
      <SelectPrimitive.ItemIndicator>
        <Icon name="check" size={14} className="text-brand-600" />
      </SelectPrimitive.ItemIndicator>
    </span>
  </SelectPrimitive.Item>
));
SelectItem.displayName = SelectPrimitive.Item.displayName;

export const SelectSeparator = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>
>(({ className = "", ...props }, ref) => (
  <SelectPrimitive.Separator
    ref={ref}
    className={`-mx-1 my-1 h-px bg-slate-100 ${className}`}
    {...props}
  />
));
SelectSeparator.displayName = SelectPrimitive.Separator.displayName;

/**
 * 开箱即用的通用 Select 组件，包装 Radix UI Select，支持空值友好映射与传统 select API 习惯。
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
