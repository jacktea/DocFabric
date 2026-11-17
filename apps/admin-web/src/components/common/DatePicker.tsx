import { DatePicker } from "@docfabric/ui/components/date-picker";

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
 * @deprecated Legacy DatePicker compatibility adapter (P2-T055).
 * Delegates directly to `@docfabric/ui` `DatePicker` (Popover + Calendar).
 * Scheduled for migration in P2-T060/P2-T064 and removal in P2-T066.
 */
export function UiDatePicker({
  sizeVariant = "sm",
  ...props
}: UiDatePickerProps) {
  return (
    <DatePicker size={sizeVariant === "sm" ? "sm" : "default"} {...props} />
  );
}
