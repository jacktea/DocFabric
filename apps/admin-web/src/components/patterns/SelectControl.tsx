import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { ReactNode } from "react";

const emptyOption = "__docfabric_empty_option__";

interface SelectControlProps {
  id?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  "data-testid"?: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: ReactNode; disabled?: boolean }[];
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  size?: "sm" | "default";
  className?: string;
}

/** Labeled form select with support for an explicit empty (inherit) option. */
export function SelectControl({
  id,
  "aria-label": label,
  "aria-invalid": invalid,
  "aria-describedby": describedBy,
  "data-testid": testId,
  value,
  onChange,
  options,
  placeholder,
  disabled,
  required,
  size,
  className,
}: SelectControlProps) {
  const selected =
    value || (options.some((option) => !option.value) ? emptyOption : "");
  return (
    <Select
      value={selected}
      onValueChange={(next) => onChange(next === emptyOption ? "" : next)}
      disabled={disabled}
      required={required}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        data-testid={testId}
        size={size}
        className={cn("w-full", className)}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper">
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value || emptyOption}
            disabled={option.disabled}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
