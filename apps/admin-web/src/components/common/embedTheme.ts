import type { ConsoleThemeDefinition } from "@docfabric/ui";

type ThemeableBoardElement = HTMLElement & {
  setTheme?: (theme: { mode: "light" | "dark"; accentColor?: string }) => void;
};

/**
 * Sync all 4 DocFabric console themes (pine / slate / warm / midnight) onto a
 * `<drawing-board-designer>` host element, including both light/dark mode and
 * custom accent/surface/border/text CSS custom properties.
 */
export function applyDrawingBoardConsoleTheme(
  el: ThemeableBoardElement,
  theme: ConsoleThemeDefinition,
  options?: { transparentBorder?: boolean },
): void {
  const { tokens, appearance, swatches } = theme;
  el.setTheme?.({ mode: appearance, accentColor: swatches.accent });

  const borderValue = options?.transparentBorder
    ? "transparent"
    : `rgb(${tokens.lineChannels})`;

  el.style.setProperty("--drawing-board-designer-accent", swatches.accent);
  el.style.setProperty(
    "--drawing-board-designer-background",
    `rgb(${tokens.canvasChannels})`,
  );
  el.style.setProperty(
    "--drawing-board-designer-panel-background",
    `rgb(${tokens.surfaceChannels})`,
  );
  el.style.setProperty(
    "--drawing-board-designer-toolbar-background",
    `rgb(${tokens.surfaceChannels})`,
  );
  el.style.setProperty("--drawing-board-designer-border-color", borderValue);
  el.style.setProperty(
    "--drawing-board-designer-color",
    `rgb(${tokens.inkChannels})`,
  );
  el.style.setProperty(
    "--drawing-board-designer-tree-color",
    `rgb(${tokens.inkChannels})`,
  );
  el.style.setProperty(
    "--drawing-board-designer-tree-hover-bg",
    `rgb(${tokens.hoverChannels})`,
  );
  el.style.setProperty(
    "--drawing-board-designer-tree-selected-bg",
    `rgb(${tokens.selectedChannels})`,
  );
  el.style.setProperty(
    "--drawing-board-designer-tree-selected-color",
    `rgb(${tokens.accentChannels})`,
  );

  // Override internal :host variables so toolbars, side panels, borders, and
  // text inherit the active DocFabric palette immediately in light and dark modes.
  el.style.setProperty("--db-surface", `rgb(${tokens.surfaceChannels})`);
  el.style.setProperty("--db-panel", `rgb(${tokens.canvasChannels})`);
  el.style.setProperty("--db-panel-strong", `rgb(${tokens.hoverChannels})`);
  el.style.setProperty("--db-border", `rgb(${tokens.lineChannels})`);
  el.style.setProperty("--db-text", `rgb(${tokens.inkChannels})`);
  el.style.setProperty("--db-muted", `rgb(${tokens.secondaryChannels})`);
  el.style.setProperty("--db-subtle", `rgb(${tokens.mutedChannels})`);
  el.style.setProperty("--db-faint", `rgb(${tokens.controlLineChannels})`);
  el.style.setProperty("--db-model-ui-text", `rgb(${tokens.inkChannels})`);
  el.style.setProperty(
    "--db-model-ui-selected",
    `rgb(${tokens.accentChannels})`,
  );
  el.style.setProperty(
    "--db-model-ui-selected-bg",
    `rgb(${tokens.selectedChannels})`,
  );
}
