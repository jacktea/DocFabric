import React, { useState } from "react";
import {
  Button,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@docfabric/ui";
import {
  EDITOR_WIDTH_OPTIONS,
  getEditorWidthOption,
  useLayoutPreferencesOptional,
  type EditorWidthMode,
} from "../layout/layoutPreferences.tsx";

export interface EditorWidthToggleProps {
  mode?: EditorWidthMode;
  onModeChange?: (mode: EditorWidthMode) => void;
  disabled?: boolean;
}

/**
 * Shared editor column width switcher (`standard` / `wide` / `full`).
 * Persists selection via `LayoutPreferenceProvider` and nudges layout observers
 * (such as `DocumentToc`) to recalculate right-side gutter placement.
 */
export const EditorWidthToggle: React.FC<EditorWidthToggleProps> = ({
  mode: controlledMode,
  onModeChange,
  disabled = false,
}) => {
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackMode, setFallbackMode] = useState<EditorWidthMode>("standard");

  const activeMode =
    controlledMode ?? layoutPrefs?.editorWidthMode ?? fallbackMode;
  const currentOption = getEditorWidthOption(activeMode);

  const handleSelect = (nextMode: EditorWidthMode) => {
    if (onModeChange) {
      onModeChange(nextMode);
    } else if (layoutPrefs) {
      layoutPrefs.setEditorWidthMode(nextMode);
    } else {
      setFallbackMode(nextMode);
    }
    if (typeof window !== "undefined") {
      const notifyResize = () => window.dispatchEvent(new Event("resize"));
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(notifyResize);
      } else {
        notifyResize();
      }
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled}
          aria-label={`正文宽幅：${currentOption.label}`}
          title={`正文宽幅：${currentOption.label}`}
          data-testid="editor-width-toggle"
          className="gap-1 font-medium text-muted-foreground hover:text-foreground"
        >
          <ConsoleIcon name="tune" size={14} />
          <span>{currentOption.shortLabel}</span>
          <ConsoleIcon name="expand_more" size={13} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="text-[11px] text-muted-foreground">
          正文列宽
        </DropdownMenuLabel>
        {EDITOR_WIDTH_OPTIONS.map((option) => {
          const active = option.mode === activeMode;
          return (
            <DropdownMenuItem
              key={option.mode}
              aria-current={active ? "true" : undefined}
              data-testid={`editor-width-option-${option.mode}`}
              onSelect={() => handleSelect(option.mode)}
              className="flex items-start gap-2 py-1.5"
            >
              <ConsoleIcon
                name="check"
                size={13}
                className={
                  active
                    ? "mt-0.5 text-primary opacity-100"
                    : "mt-0.5 opacity-0"
                }
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-foreground">
                  {option.label}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {option.description}
                </div>
              </div>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
