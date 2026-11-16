import React, { useEffect, useRef, useState } from "react";
import { Icon } from "../common/Icon.tsx";
import { useConsoleTheme } from "../../theme/ThemeProvider.tsx";
import {
  CONSOLE_THEMES,
  CONSOLE_THEME_ORDER,
  type ConsoleThemePreference,
} from "../../theme/consoleThemes.ts";

interface ThemeOptionListProps {
  onSelect?: () => void;
  compact?: boolean;
}

export const ThemeOptionList: React.FC<ThemeOptionListProps> = ({
  onSelect,
  compact = false,
}) => {
  const { preference, resolvedTheme, setPreference } = useConsoleTheme();

  const choose = (next: ConsoleThemePreference) => {
    setPreference(next);
    onSelect?.();
  };

  return (
    <div className={compact ? "space-y-1" : "space-y-1.5"}>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={preference === "system"}
        onClick={() => choose("system")}
        className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
          preference === "system"
            ? "bg-[var(--console-selected)] text-[var(--console-accent)] font-medium"
            : "text-[var(--console-secondary)] hover:bg-[var(--console-hover)]"
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <Icon name="contrast" size={15} />
          <span className="truncate">跟随系统</span>
        </span>
        <span className="text-[11px] console-muted shrink-0">
          {preference === "system" ? `当前：${resolvedTheme.name}` : "自动"}
        </span>
      </button>

      <div className="grid grid-cols-1 gap-1 pt-0.5">
        {CONSOLE_THEME_ORDER.map((themeId) => {
          const theme = CONSOLE_THEMES[themeId];
          const active = preference === themeId;
          return (
            <button
              key={theme.id}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              onClick={() => choose(theme.id)}
              className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                active
                  ? "bg-[var(--console-selected)] text-[var(--console-accent)]"
                  : "text-[var(--console-ink)] hover:bg-[var(--console-hover)]"
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <span
                  aria-hidden="true"
                  className="inline-flex h-5 w-7 shrink-0 overflow-hidden rounded border border-[var(--console-control-line)]"
                  style={{ background: theme.swatches.canvas }}
                >
                  <span
                    className="w-2.5 h-full"
                    style={{ background: theme.swatches.surface }}
                  />
                  <span
                    className="flex-1 h-full"
                    style={{ background: theme.swatches.accent }}
                  />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-medium leading-tight truncate">
                    {theme.name}
                  </span>
                  {!compact && (
                    <span className="block text-[11px] console-muted truncate mt-0.5">
                      {theme.description}
                    </span>
                  )}
                </span>
              </span>
              {active && (
                <Icon
                  name="check"
                  size={15}
                  className="text-[var(--console-accent)] shrink-0"
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const ThemeSwitcherButton: React.FC = () => {
  const { preference, resolvedTheme } = useConsoleTheme();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="h-8 px-2 inline-flex items-center gap-1.5 rounded-lg text-xs text-[var(--console-secondary)] hover:bg-[var(--console-hover)] hover:text-[var(--console-ink)] transition-colors"
        title={`切换主题（当前：${
          preference === "system"
            ? `跟随系统 · ${resolvedTheme.name}`
            : resolvedTheme.name
        }）`}
        aria-label="切换主题"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span
          aria-hidden="true"
          className="h-3 w-3 rounded-full border border-[var(--console-control-line)] shrink-0"
          style={{ background: resolvedTheme.swatches.accent }}
        />
        <span className="hidden md:inline font-medium">
          {resolvedTheme.name}
        </span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="控制台主题"
          className="console-panel absolute right-0 top-full mt-1.5 w-72 p-2 shadow-lg z-50"
        >
          <div className="px-2 py-1 text-[11px] font-medium console-muted">
            控制台主题
          </div>
          <ThemeOptionList onSelect={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
};
