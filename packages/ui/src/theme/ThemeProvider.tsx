import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  applyConsoleTheme,
  CONSOLE_THEMES,
  CONSOLE_THEME_STORAGE_KEY,
  DEFAULT_CONSOLE_THEME,
  getSystemPrefersDark,
  loadConsoleThemePreference,
  resolveConsoleTheme,
  saveConsoleThemePreference,
  type ConsoleThemeDefinition,
  type ConsoleThemePreference,
} from "./consoleThemes.ts";

export interface ConsoleThemeContextValue {
  preference: ConsoleThemePreference;
  resolvedTheme: ConsoleThemeDefinition;
  setPreference: (preference: ConsoleThemePreference) => void;
}

const DEFAULT_VALUE: ConsoleThemeContextValue = {
  preference: DEFAULT_CONSOLE_THEME,
  resolvedTheme: CONSOLE_THEMES[DEFAULT_CONSOLE_THEME],
  setPreference: () => {},
};

const ConsoleThemeContext =
  createContext<ConsoleThemeContextValue>(DEFAULT_VALUE);

export interface ThemeProviderProps {
  children: React.ReactNode;
  defaultPreference?: ConsoleThemePreference;
  storageKey?: string;
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({
  children,
  defaultPreference,
  storageKey = CONSOLE_THEME_STORAGE_KEY,
}) => {
  const [preference, setPreferenceState] = useState<ConsoleThemePreference>(
    () => {
      const loaded = loadConsoleThemePreference(storageKey);
      if (
        defaultPreference &&
        typeof window !== "undefined" &&
        window.localStorage?.getItem(storageKey) === null
      ) {
        return defaultPreference;
      }
      return loaded;
    },
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    getSystemPrefersDark(),
  );

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
    };
    setSystemPrefersDark(media.matches);
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }
    return undefined;
  }, []);

  const resolvedTheme = useMemo(
    () => resolveConsoleTheme(preference, systemPrefersDark),
    [preference, systemPrefersDark],
  );

  useEffect(() => {
    applyConsoleTheme(resolvedTheme);
  }, [resolvedTheme]);

  const setPreference = useCallback(
    (next: ConsoleThemePreference) => {
      setPreferenceState(next);
      saveConsoleThemePreference(next, storageKey);
      applyConsoleTheme(resolveConsoleTheme(next));
    },
    [storageKey],
  );

  const value = useMemo(
    () => ({ preference, resolvedTheme, setPreference }),
    [preference, resolvedTheme, setPreference],
  );

  return (
    <ConsoleThemeContext.Provider value={value}>
      {children}
    </ConsoleThemeContext.Provider>
  );
};

export function useConsoleTheme(): ConsoleThemeContextValue {
  return useContext(ConsoleThemeContext);
}
