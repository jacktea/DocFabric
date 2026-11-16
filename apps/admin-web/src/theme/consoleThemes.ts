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
}

export const DEFAULT_CONSOLE_THEME: ConsoleThemeId = "pine";
export const CONSOLE_THEME_STORAGE_KEY = "docfabric:console-theme";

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

export function loadConsoleThemePreference(): ConsoleThemePreference {
  if (typeof window === "undefined") return DEFAULT_CONSOLE_THEME;
  try {
    const raw = window.localStorage?.getItem(CONSOLE_THEME_STORAGE_KEY);
    return isConsoleThemePreference(raw) ? raw : DEFAULT_CONSOLE_THEME;
  } catch {
    return DEFAULT_CONSOLE_THEME;
  }
}

export function saveConsoleThemePreference(
  preference: ConsoleThemePreference,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(CONSOLE_THEME_STORAGE_KEY, preference);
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
}

export function initializeConsoleTheme(): ConsoleThemeDefinition {
  const preference = loadConsoleThemePreference();
  const theme = resolveConsoleTheme(preference);
  applyConsoleTheme(theme);
  return theme;
}
