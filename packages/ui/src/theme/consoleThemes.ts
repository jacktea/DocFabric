export type ConsoleThemeId = "pine" | "slate" | "warm" | "midnight";
export type ConsoleThemePreference = ConsoleThemeId | "system";
export type ConsoleAppearance = "light" | "dark";

export interface ConsoleThemeTokens {
  surfaceChannels: string;
  canvasChannels: string;
  sidebarChannels: string;
  hoverChannels: string;
  lineChannels: string;
  controlLineChannels: string;
  inkChannels: string;
  secondaryChannels: string;
  mutedChannels: string;
  accentChannels: string;
  accentStrongChannels: string;
  onAccentChannels: string;
  selectedChannels: string;
  selectionLineChannels: string;
}

export interface ConsoleSemanticStatusTokens {
  destructive: string;
  destructiveForeground: string;
  destructiveSurface: string;
  destructiveSurfaceForeground: string;
  destructiveBorder: string;
  success: string;
  successForeground: string;
  successSurface: string;
  successSurfaceForeground: string;
  successBorder: string;
  warning: string;
  warningForeground: string;
  warningSurface: string;
  warningSurfaceForeground: string;
  warningBorder: string;
  info: string;
  infoForeground: string;
  infoSurface: string;
  infoSurfaceForeground: string;
  infoBorder: string;
}

export interface ConsoleThemeDefinition {
  id: ConsoleThemeId;
  name: string;
  description: string;
  appearance: ConsoleAppearance;
  swatches: {
    canvas: string;
    surface: string;
    accent: string;
  };
  tokens: ConsoleThemeTokens;
  semantic: ConsoleSemanticStatusTokens;
}

export const DEFAULT_CONSOLE_THEME: ConsoleThemeId = "pine";
export const CONSOLE_THEME_STORAGE_KEY = "docfabric:console-theme";

const LIGHT_SEMANTIC_STATUS_TOKENS: ConsoleSemanticStatusTokens = {
  destructive: "#dc2626",
  destructiveForeground: "#ffffff",
  destructiveSurface: "#fef2f2",
  destructiveSurfaceForeground: "#991b1b",
  destructiveBorder: "#fecaca",
  success: "#15803d",
  successForeground: "#ffffff",
  successSurface: "#ecfdf5",
  successSurfaceForeground: "#065f46",
  successBorder: "#a7f3d0",
  warning: "#b45309",
  warningForeground: "#ffffff",
  warningSurface: "#fffbeb",
  warningSurfaceForeground: "#92400e",
  warningBorder: "#fde68a",
  info: "#1d4ed8",
  infoForeground: "#ffffff",
  infoSurface: "#eff6ff",
  infoSurfaceForeground: "#1e40af",
  infoBorder: "#bfdbfe",
};

const DARK_SEMANTIC_STATUS_TOKENS: ConsoleSemanticStatusTokens = {
  destructive: "#dc2626",
  destructiveForeground: "#ffffff",
  destructiveSurface: "#36171a",
  destructiveSurfaceForeground: "#fecaca",
  destructiveBorder: "#7f1d1d",
  success: "#34d399",
  successForeground: "#071c10",
  successSurface: "#132b20",
  successSurfaceForeground: "#86efac",
  successBorder: "#166534",
  warning: "#f59e0b",
  warningForeground: "#1c1404",
  warningSurface: "#2e220d",
  warningSurfaceForeground: "#fde68a",
  warningBorder: "#92400e",
  info: "#38bdf8",
  infoForeground: "#082032",
  infoSurface: "#112636",
  infoSurfaceForeground: "#bae6fd",
  infoBorder: "#1e40af",
};

export const CONSOLE_THEMES: Record<ConsoleThemeId, ConsoleThemeDefinition> = {
  pine: {
    id: "pine",
    name: "深松绿",
    description: "微绿纸灰与深松强调，默认控制台基调",
    appearance: "light",
    swatches: {
      canvas: "#f4f6f4",
      surface: "#ffffff",
      accent: "#1a5e48",
    },
    tokens: {
      surfaceChannels: "255 255 255",
      canvasChannels: "244 246 244",
      sidebarChannels: "234 239 236",
      hoverChannels: "238 242 239",
      lineChannels: "219 226 221",
      controlLineChannels: "189 204 195",
      inkChannels: "26 40 33",
      secondaryChannels: "57 75 65",
      mutedChannels: "81 100 89",
      accentChannels: "26 94 72",
      accentStrongChannels: "18 72 54",
      onAccentChannels: "255 255 255",
      selectedChannels: "225 239 231",
      selectionLineChannels: "185 215 198",
    },
    semantic: LIGHT_SEMANTIC_STATUS_TOKENS,
  },
  slate: {
    id: "slate",
    name: "青黛石板",
    description: "冷调石板灰与钴蓝强调，利落技术感",
    appearance: "light",
    swatches: {
      canvas: "#f4f6f9",
      surface: "#ffffff",
      accent: "#2563eb",
    },
    tokens: {
      surfaceChannels: "255 255 255",
      canvasChannels: "244 246 249",
      sidebarChannels: "235 239 245",
      hoverChannels: "238 242 248",
      lineChannels: "218 225 235",
      controlLineChannels: "186 198 214",
      inkChannels: "22 32 48",
      secondaryChannels: "58 72 94",
      mutedChannels: "84 99 122",
      accentChannels: "37 99 235",
      accentStrongChannels: "29 78 216",
      onAccentChannels: "255 255 255",
      selectedChannels: "228 238 254",
      selectionLineChannels: "184 209 248",
    },
    semantic: LIGHT_SEMANTIC_STATUS_TOKENS,
  },
  warm: {
    id: "warm",
    name: "暖纸墨韵",
    description: "温润米纸底色与赭石强调，长时间阅读舒适",
    appearance: "light",
    swatches: {
      canvas: "#f6f4ef",
      surface: "#fffdfa",
      accent: "#9a4824",
    },
    tokens: {
      surfaceChannels: "255 253 250",
      canvasChannels: "246 244 239",
      sidebarChannels: "238 234 226",
      hoverChannels: "241 237 229",
      lineChannels: "224 218 208",
      controlLineChannels: "196 188 175",
      inkChannels: "38 33 28",
      secondaryChannels: "77 69 60",
      mutedChannels: "105 95 84",
      accentChannels: "154 72 36",
      accentStrongChannels: "124 56 26",
      onAccentChannels: "255 255 255",
      selectedChannels: "245 233 224",
      selectionLineChannels: "227 199 179",
    },
    semantic: LIGHT_SEMANTIC_STATUS_TOKENS,
  },
  midnight: {
    id: "midnight",
    name: "深邃松夜",
    description: "低眩光深墨松影与亮翡翠强调",
    appearance: "dark",
    swatches: {
      canvas: "#101513",
      surface: "#181f1c",
      accent: "#4ac191",
    },
    tokens: {
      surfaceChannels: "24 31 28",
      canvasChannels: "16 21 19",
      sidebarChannels: "20 26 23",
      hoverChannels: "32 41 37",
      lineChannels: "46 58 52",
      controlLineChannels: "66 84 75",
      inkChannels: "235 242 238",
      secondaryChannels: "189 204 196",
      mutedChannels: "141 159 149",
      accentChannels: "74 193 145",
      accentStrongChannels: "54 166 121",
      onAccentChannels: "14 22 18",
      selectedChannels: "25 58 45",
      selectionLineChannels: "46 99 77",
    },
    semantic: DARK_SEMANTIC_STATUS_TOKENS,
  },
};

export const CONSOLE_THEME_ORDER: ConsoleThemeId[] = [
  "pine",
  "slate",
  "warm",
  "midnight",
];

const CSS_VAR_MAP: Record<keyof ConsoleThemeTokens, string> = {
  surfaceChannels: "--console-surface-channels",
  canvasChannels: "--console-canvas-channels",
  sidebarChannels: "--console-sidebar-channels",
  hoverChannels: "--console-hover-channels",
  lineChannels: "--console-line-channels",
  controlLineChannels: "--console-control-line-channels",
  inkChannels: "--console-ink-channels",
  secondaryChannels: "--console-secondary-channels",
  mutedChannels: "--console-muted-channels",
  accentChannels: "--console-accent-channels",
  accentStrongChannels: "--console-accent-strong-channels",
  onAccentChannels: "--console-on-accent-channels",
  selectedChannels: "--console-selected-channels",
  selectionLineChannels: "--console-selection-line-channels",
};

const SEMANTIC_VAR_MAP: Record<keyof ConsoleSemanticStatusTokens, string> = {
  destructive: "--destructive",
  destructiveForeground: "--destructive-foreground",
  destructiveSurface: "--destructive-surface",
  destructiveSurfaceForeground: "--destructive-surface-foreground",
  destructiveBorder: "--destructive-border",
  success: "--success",
  successForeground: "--success-foreground",
  successSurface: "--success-surface",
  successSurfaceForeground: "--success-surface-foreground",
  successBorder: "--success-border",
  warning: "--warning",
  warningForeground: "--warning-foreground",
  warningSurface: "--warning-surface",
  warningSurfaceForeground: "--warning-surface-foreground",
  warningBorder: "--warning-border",
  info: "--info",
  infoForeground: "--info-foreground",
  infoSurface: "--info-surface",
  infoSurfaceForeground: "--info-surface-foreground",
  infoBorder: "--info-border",
};

export function isConsoleThemeId(value: unknown): value is ConsoleThemeId {
  return (
    value === "pine" ||
    value === "slate" ||
    value === "warm" ||
    value === "midnight"
  );
}

export function isConsoleThemePreference(
  value: unknown,
): value is ConsoleThemePreference {
  return value === "system" || isConsoleThemeId(value);
}

export function getSystemPrefersDark(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function resolveConsoleTheme(
  preference: ConsoleThemePreference,
  systemPrefersDark = getSystemPrefersDark(),
): ConsoleThemeDefinition {
  if (preference === "system") {
    return systemPrefersDark
      ? CONSOLE_THEMES.midnight
      : CONSOLE_THEMES[DEFAULT_CONSOLE_THEME];
  }
  return CONSOLE_THEMES[preference] ?? CONSOLE_THEMES[DEFAULT_CONSOLE_THEME];
}

export function loadConsoleThemePreference(
  storageKey = CONSOLE_THEME_STORAGE_KEY,
): ConsoleThemePreference {
  if (typeof window === "undefined") return DEFAULT_CONSOLE_THEME;
  try {
    const raw = window.localStorage?.getItem(storageKey);
    return isConsoleThemePreference(raw) ? raw : DEFAULT_CONSOLE_THEME;
  } catch {
    return DEFAULT_CONSOLE_THEME;
  }
}

export function saveConsoleThemePreference(
  preference: ConsoleThemePreference,
  storageKey = CONSOLE_THEME_STORAGE_KEY,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(storageKey, preference);
  } catch {
    // Ignore private mode / storage quota errors.
  }
}

export function applyConsoleTheme(
  theme: ConsoleThemeDefinition,
  target?: HTMLElement | null,
): void {
  const root =
    target ??
    (typeof document !== "undefined" ? document.documentElement : null);
  if (!root) return;
  root.setAttribute("data-console-theme", theme.id);
  root.setAttribute("data-console-appearance", theme.appearance);
  root.style.colorScheme = theme.appearance;
  (Object.keys(CSS_VAR_MAP) as Array<keyof ConsoleThemeTokens>).forEach(
    (key) => {
      root.style.setProperty(CSS_VAR_MAP[key], theme.tokens[key]);
    },
  );
  (
    Object.keys(SEMANTIC_VAR_MAP) as Array<keyof ConsoleSemanticStatusTokens>
  ).forEach((key) => {
    root.style.setProperty(SEMANTIC_VAR_MAP[key], theme.semantic[key]);
  });
}

export function initializeConsoleTheme(): ConsoleThemeDefinition {
  const preference = loadConsoleThemePreference();
  const theme = resolveConsoleTheme(preference);
  applyConsoleTheme(theme);
  return theme;
}
