export type PasswordStrengthLevel = "weak" | "medium" | "strong";

export interface PasswordStrength {
  level: PasswordStrengthLevel;
  label: string;
  hint: string;
}

const COMPOSITION_HINT = "建议同时包含字母、数字和符号（不强制）。";

/**
 * Non-blocking password strength hint. The server policy only enforces the
 * length and the "must not equal an account name" rule; this score never
 * gates submission.
 */
export function passwordStrength(value: string): PasswordStrength {
  if (value.length < 8) {
    return { level: "weak", label: "弱", hint: "至少 8 个字符。" };
  }
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(
    (pattern) => pattern.test(value),
  ).length;
  if (value.length >= 12 && classes >= 3) {
    return { level: "strong", label: "强", hint: COMPOSITION_HINT };
  }
  if (classes >= 2 || value.length >= 12) {
    return { level: "medium", label: "中", hint: COMPOSITION_HINT };
  }
  return { level: "weak", label: "弱", hint: COMPOSITION_HINT };
}
