import React from "react";
import {
  passwordStrength,
  type PasswordStrengthLevel,
} from "../../utils/passwordStrength.ts";

const LEVEL_CLASS: Record<PasswordStrengthLevel, string> = {
  weak: "text-muted-foreground",
  medium: "text-foreground",
  strong: "text-foreground",
};

/**
 * Inline password strength hint. It is intentionally non-blocking: the form
 * still submits, and the server applies only the length/name policy.
 */
export const PasswordStrengthHint: React.FC<{ value: string }> = ({
  value,
}) => {
  if (!value) return null;
  const strength = passwordStrength(value);
  return (
    <p
      className="text-xs leading-relaxed text-muted-foreground"
      aria-live="polite"
    >
      密码强度：
      <span className={`font-medium ${LEVEL_CLASS[strength.level]}`}>
        {strength.label}
      </span>
      {" · "}
      {strength.hint}
    </p>
  );
};
