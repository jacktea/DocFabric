import * as React from "react";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";

export interface FormFieldControlProps {
  id: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  "aria-required"?: boolean;
}

export interface FormFieldProps {
  id: string;
  label: React.ReactNode;
  required?: boolean;
  description?: React.ReactNode;
  error?: React.ReactNode;
  orientation?: "vertical" | "horizontal" | "responsive";
  disabled?: boolean;
  className?: string;
  children:
    | React.ReactNode
    | ((controlProps: FormFieldControlProps) => React.ReactNode);
}

/**
 * Accessible form field wrapper built on `@docfabric/ui` `Field` primitives.
 * Links `<label htmlFor={id}>`, `aria-describedby` (description + error), and `FieldError` live alerts.
 */
export const FormField: React.FC<FormFieldProps> = ({
  id,
  label,
  required = false,
  description,
  error,
  orientation = "vertical",
  disabled = false,
  className,
  children,
}) => {
  const hasError = Boolean(error);
  const descId = description ? `${id}-description` : undefined;
  const errorId = hasError ? `${id}-error` : undefined;
  const describedBy = [descId, errorId].filter(Boolean).join(" ") || undefined;

  const controlProps: FormFieldControlProps = {
    id,
    "aria-invalid": hasError || undefined,
    "aria-describedby": describedBy,
    "aria-required": required || undefined,
  };

  const renderedControl =
    typeof children === "function" ? children(controlProps) : children;

  if (orientation === "horizontal") {
    return (
      <Field
        orientation="horizontal"
        data-invalid={hasError || undefined}
        data-disabled={disabled || undefined}
        className={className}
      >
        <FieldContent>
          <div className="flex items-center gap-1">
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            {required && (
              <span
                aria-hidden="true"
                className="text-[13px] leading-snug font-medium text-destructive"
              >
                *
              </span>
            )}
          </div>
          {description && (
            <FieldDescription id={descId}>{description}</FieldDescription>
          )}
          {hasError && <FieldError id={errorId}>{error}</FieldError>}
        </FieldContent>
        {renderedControl}
      </Field>
    );
  }

  return (
    <Field
      orientation={orientation}
      data-invalid={hasError || undefined}
      data-disabled={disabled || undefined}
      className={cn("gap-1.5", className)}
    >
      <div className="flex items-center gap-1">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        {required && (
          <span
            aria-hidden="true"
            className="text-[13px] leading-snug font-medium text-destructive"
          >
            *
          </span>
        )}
      </div>
      {renderedControl}
      {description && (
        <FieldDescription id={descId}>{description}</FieldDescription>
      )}
      {hasError && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
};
