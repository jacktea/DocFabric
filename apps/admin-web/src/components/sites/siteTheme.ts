import type { components } from "@docfabric/core-client";

type Schemas = components["schemas"];
export type ThemeColor = Schemas["ThemeColor"];
export type ThemeTokenOverrides = Schemas["ThemeTokenOverrides"];
export type ThemeTokenSet = Schemas["ThemeTokenSet"];
export type ThemeContrastCheck = Schemas["ThemeContrastCheck"];
export type ThemeContrastLevel = Schemas["ThemeContrastLevel"];

/** Closed presentation-token set (P3-T004). There is deliberately no escape
 * hatch: no arbitrary tokens, no custom CSS/JS, no theme marketplace. */
export const THEME_TOKEN_KEYS = [
  "brandPrimary",
  "pageBackground",
  "bodyText",
  "bodyLink",
  "sidebarBackground",
  "mutedText",
  "borderDivider",
  "containerBackground",
] as const;
export type ThemeTokenKey = (typeof THEME_TOKEN_KEYS)[number];

export const THEME_TOKEN_LABELS: Record<ThemeTokenKey, string> = {
  brandPrimary: "品牌主色",
  pageBackground: "页面主背景",
  bodyText: "正文文字",
  bodyLink: "正文链接色",
  sidebarBackground: "左侧导航背景",
  mutedText: "弱化文字",
  borderDivider: "轻量边框分割线",
  containerBackground: "浅色容器背景",
};

/** The one frozen visual baseline (prototype 10b42562). All five
 * template-initialized presets share it today; per-module palette tuning is a
 * post-implementation refinement per the frozen design note. An empty string
 * means "follow the effective brand primary" (bodyLink only). */
export const THEME_BASELINE: Record<ThemeTokenKey, ThemeColor | ""> = {
  brandPrimary: "#4338CA",
  pageBackground: "#FFFFFF",
  bodyText: "#1E293B",
  bodyLink: "",
  sidebarBackground: "#F8FAFC",
  mutedText: "#64748B",
  borderDivider: "#E2E8F0",
  containerBackground: "#F1F5F9",
};

export const THEME_PRESET_LABELS: Record<string, string> = {
  "help-center": "Help Center",
  "developer-portal": "Developer Portal",
  "internal-knowledge": "Internal Knowledge",
  "partner-portal": "Partner Portal",
  blank: "Blank Site",
};

export const THEME_HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** @param {string} key */
export function themePresetLabel(key: string): string {
  return THEME_PRESET_LABELS[key] ?? key;
}

/** Resolve overrides over a preset: every token falls back to its preset
 * default and an unset bodyLink follows the effective brand primary. */
export function effectiveThemeTokens(
  overrides: ThemeTokenOverrides,
  preset: Record<ThemeTokenKey, ThemeColor | ""> = THEME_BASELINE,
): ThemeTokenSet {
  const pick = (
    value: ThemeColor | null | undefined,
    fallback: ThemeColor,
  ): ThemeColor => (value === null || value === undefined ? fallback : value);
  const brand = pick(overrides.brandPrimary, preset.brandPrimary as ThemeColor);
  return {
    brandPrimary: brand,
    pageBackground: pick(
      overrides.pageBackground,
      preset.pageBackground as ThemeColor,
    ),
    bodyText: pick(overrides.bodyText, preset.bodyText as ThemeColor),
    bodyLink: pick(overrides.bodyLink, brand),
    sidebarBackground: pick(
      overrides.sidebarBackground,
      preset.sidebarBackground as ThemeColor,
    ),
    mutedText: pick(overrides.mutedText, preset.mutedText as ThemeColor),
    borderDivider: pick(
      overrides.borderDivider,
      preset.borderDivider as ThemeColor,
    ),
    containerBackground: pick(
      overrides.containerBackground,
      preset.containerBackground as ThemeColor,
    ),
  };
}

/** Preset defaults with the follow-brand rule already resolved. */
export function presetThemeTokens(
  preset: Record<ThemeTokenKey, ThemeColor | ""> = THEME_BASELINE,
): ThemeTokenSet {
  return effectiveThemeTokens(
    {
      brandPrimary: null,
      pageBackground: null,
      bodyText: null,
      bodyLink: null,
      sidebarBackground: null,
      mutedText: null,
      borderDivider: null,
      containerBackground: null,
    },
    preset,
  );
}

/** WCAG relative luminance; channels are sRGB bytes at hex offsets 1-2, 3-4, 5-6. @param {string} hex */
export function themeLuminance(hex: string): number {
  const channel = (index: number) => {
    const value = parseInt(hex.slice(1 + 2 * index, 3 + 2 * index), 16) / 255;
    return value <= 0.03928
      ? value / 12.92
      : Math.pow((value + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** Two-decimal rounded WCAG contrast ratio, matching the server exactly. */
export function themeRatio(foreground: string, background: string): number {
  const a = themeLuminance(foreground);
  const b = themeLuminance(background);
  const [light, dark] = a >= b ? [a, b] : [b, a];
  return Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100;
}

export function themeContrastLevel(ratio: number): ThemeContrastLevel {
  if (ratio >= 4.5) return "ok";
  return ratio >= 3 ? "warn" : "fail";
}

/** Fixed advisory pair list, mirrored from the contract. */
export const THEME_CONTRAST_PAIRS: [ThemeTokenKey, ThemeTokenKey][] = [
  ["bodyText", "pageBackground"],
  ["bodyLink", "pageBackground"],
  ["mutedText", "pageBackground"],
  ["brandPrimary", "pageBackground"],
  ["bodyText", "sidebarBackground"],
  ["mutedText", "sidebarBackground"],
];

export function themeContrastReport(
  tokens: ThemeTokenSet,
): ThemeContrastCheck[] {
  return THEME_CONTRAST_PAIRS.map(([foreground, background]) => {
    const ratio = themeRatio(tokens[foreground], tokens[background]);
    return { foreground, background, ratio, level: themeContrastLevel(ratio) };
  });
}

/** @param {ThemeTokenOverrides} overrides */
export function overriddenCount(overrides: ThemeTokenOverrides): number {
  return THEME_TOKEN_KEYS.filter(
    (key) => overrides[key] !== null && overrides[key] !== undefined,
  ).length;
}

export function overridesEqual(
  a: ThemeTokenOverrides,
  b: ThemeTokenOverrides,
): boolean {
  return THEME_TOKEN_KEYS.every((key) => a[key] === b[key]);
}

/** @param {ThemeTokenOverrides} overrides */
export function emptyOverrides(): ThemeTokenOverrides {
  return {
    brandPrimary: null,
    pageBackground: null,
    bodyText: null,
    bodyLink: null,
    sidebarBackground: null,
    mutedText: null,
    borderDivider: null,
    containerBackground: null,
  };
}

export function themeContrastSummary(report: ThemeContrastCheck[]): {
  label: string;
  tone: "ok" | "warn" | "fail";
} {
  const fail = report.filter((c) => c.level === "fail").length;
  const warn = report.filter((c) => c.level === "warn").length;
  if (fail > 0) return { label: `对比度提示：${fail} 项不足`, tone: "fail" };
  if (warn > 0) return { label: `对比度提示：${warn} 项偏弱`, tone: "warn" };
  // The weakest passing pair is the binding figure, so it is the one shown.
  const weakest = Math.min(...report.map((c) => c.ratio));
  return {
    label: `对比度检查良好 ${weakest.toFixed(2).replace(/\.?0+$/, "")}:1`,
    tone: "ok",
  };
}
