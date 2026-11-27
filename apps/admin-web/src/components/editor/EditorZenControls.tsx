import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button, ConsoleIcon } from "@docfabric/ui";
import {
  isZenModeShortcut,
  shouldExitZenOnEscape,
  useLayoutPreferencesOptional,
} from "../layout/layoutPreferences.tsx";

export interface EditorZenControlsProps {
  zenMode?: boolean;
  onZenModeChange?: (zen: boolean) => void;
  previewMode?: boolean;
  hasOpenOverlay?: boolean;
  disabled?: boolean;
}

/**
 * Shared Zen Mode toggle + keyboard lifecycle (`Cmd/Ctrl + Shift + F` toggle,
 * overlay-safe `Esc` exit, and automatic reset on unmount).
 */
export const EditorZenControls: React.FC<EditorZenControlsProps> = ({
  zenMode: controlledZenMode,
  onZenModeChange,
  previewMode = false,
  hasOpenOverlay = false,
  disabled = false,
}) => {
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackZen, setFallbackZen] = useState(false);

  const activeZenMode =
    controlledZenMode ?? layoutPrefs?.zenMode ?? fallbackZen;

  const commitZenMode = useCallback(
    (next: boolean) => {
      if (onZenModeChange) {
        onZenModeChange(next);
      } else if (layoutPrefs) {
        layoutPrefs.setZenMode(next);
      } else {
        setFallbackZen(next);
      }
      if (typeof window !== "undefined") {
        const notifyResize = () => window.dispatchEvent(new Event("resize"));
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(notifyResize);
        } else {
          notifyResize();
        }
      }
    },
    [layoutPrefs, onZenModeChange],
  );

  const commitZenRef = useRef(commitZenMode);
  commitZenRef.current = commitZenMode;

  const stateRef = useRef({
    activeZenMode,
    previewMode,
    hasOpenOverlay,
    disabled,
  });
  stateRef.current = {
    activeZenMode,
    previewMode,
    hasOpenOverlay,
    disabled,
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const state = stateRef.current;
      if (isZenModeShortcut(event)) {
        if (state.disabled || state.hasOpenOverlay) return;
        if (
          typeof document !== "undefined" &&
          document.querySelector(
            '[role="dialog"], [role="alertdialog"], dialog[open]',
          )
        ) {
          return;
        }
        event.preventDefault();
        commitZenRef.current(!state.activeZenMode);
        return;
      }

      if (
        shouldExitZenOnEscape({
          zenMode: state.activeZenMode,
          key: event.key,
          defaultPrevented: event.defaultPrevented,
          previewMode: state.previewMode,
          hasOpenOverlay: state.hasOpenOverlay,
        })
      ) {
        event.preventDefault();
        commitZenRef.current(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Leaving or unmounting the editor view must always clear transient Zen mode.
  useEffect(() => {
    return () => {
      commitZenRef.current(false);
    };
  }, []);

  return (
    <Button
      type="button"
      variant={activeZenMode ? "secondary" : "ghost"}
      size="xs"
      disabled={disabled}
      aria-pressed={activeZenMode}
      aria-label={activeZenMode ? "退出专注 (Esc)" : "进入专注模式"}
      title={
        activeZenMode
          ? "退出专注模式 (Esc 或 Cmd/Ctrl + Shift + F)"
          : "进入专注模式 (Cmd/Ctrl + Shift + F)"
      }
      data-testid="editor-zen-toggle"
      onClick={() => commitZenMode(!activeZenMode)}
      className={
        activeZenMode
          ? "gap-1.5 border border-primary/30 bg-accent text-accent-foreground font-medium shadow-xs"
          : "gap-1 text-muted-foreground hover:text-foreground"
      }
    >
      <ConsoleIcon name={activeZenMode ? "close" : "open_in_full"} size={14} />
      <span>{activeZenMode ? "退出专注 (Esc)" : "专注"}</span>
    </Button>
  );
};
