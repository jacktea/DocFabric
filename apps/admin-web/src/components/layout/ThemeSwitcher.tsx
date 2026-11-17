import React, { useState } from "react";
import {
  Button,
  ConsoleIcon,
  CONSOLE_THEMES,
  CONSOLE_THEME_ORDER,
  Popover,
  PopoverContent,
  PopoverTrigger,
  useConsoleTheme,
  type ConsoleThemePreference,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";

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
      <Button
        type="button"
        variant="ghost"
        size="sm"
        role="menuitemradio"
        aria-checked={preference === "system"}
        onClick={() => choose("system")}
        className={cn(
          "h-auto w-full justify-between gap-2 px-2.5 py-1.5 text-left text-xs font-normal",
          preference === "system"
            ? "bg-accent text-accent-foreground font-medium hover:bg-accent hover:text-accent-foreground"
            : "text-secondary-foreground",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <ConsoleIcon name="contrast" size={15} />
          <span className="truncate">跟随系统</span>
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {preference === "system" ? `当前：${resolvedTheme.name}` : "自动"}
        </span>
      </Button>

      <div className="grid grid-cols-1 gap-1 pt-0.5">
        {CONSOLE_THEME_ORDER.map((themeId) => {
          const theme = CONSOLE_THEMES[themeId];
          const active = preference === themeId;
          return (
            <Button
              key={theme.id}
              type="button"
              variant="ghost"
              size="sm"
              role="menuitemradio"
              aria-checked={active}
              onClick={() => choose(theme.id)}
              className={cn(
                "h-auto w-full justify-between gap-2.5 px-2.5 py-1.5 text-left font-normal",
                active
                  ? "bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground"
                  : "text-foreground",
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="inline-flex h-5 w-7 shrink-0 overflow-hidden rounded border border-input"
                  style={{ background: theme.swatches.canvas }}
                >
                  <span
                    className="h-full w-2.5"
                    style={{ background: theme.swatches.surface }}
                  />
                  <span
                    className="h-full flex-1"
                    style={{ background: theme.swatches.accent }}
                  />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium leading-tight">
                    {theme.name}
                  </span>
                  {!compact && (
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {theme.description}
                    </span>
                  )}
                </span>
              </span>
              {active && (
                <ConsoleIcon
                  name="check"
                  size={15}
                  className="shrink-0 text-primary"
                />
              )}
            </Button>
          );
        })}
      </div>
    </div>
  );
};

export const ThemeSwitcherButton: React.FC = () => {
  const { preference, resolvedTheme } = useConsoleTheme();
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="gap-1.5 px-2 text-xs text-secondary-foreground"
          title={`切换主题（当前：${
            preference === "system"
              ? `跟随系统 · ${resolvedTheme.name}`
              : resolvedTheme.name
          }）`}
          aria-label="切换主题"
          aria-expanded={open}
        >
          <span
            aria-hidden="true"
            className="size-3 shrink-0 rounded-full border border-input"
            style={{ background: resolvedTheme.swatches.accent }}
          />
          <span className="hidden font-medium md:inline">
            {resolvedTheme.name}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="控制台主题" className="w-72 p-2">
        <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
          控制台主题
        </div>
        <ThemeOptionList onSelect={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
};
