export const LAYOUT_PREFERENCES_STORAGE_KEY = "docfabric.admin.layout.v1";

export const MIN_SPACE_TREE_WIDTH = 200;
export const MAX_SPACE_TREE_WIDTH = 380;
export const DEFAULT_SPACE_TREE_WIDTH = 256;
export const SPACE_TREE_KEYBOARD_STEP = 16;

export type EditorWidthMode = "standard" | "wide" | "full";
export type WorkspaceSidebarOverride = "expanded" | "collapsed" | null;

export interface PersistedLayoutPreferences {
  sidebarCollapsed: boolean;
  autoCollapseSidebarInWorkspace: boolean;
  spaceTreeCollapsed: boolean;
  spaceTreeWidth: number;
  editorWidthMode: EditorWidthMode;
  assetFolderCollapsed: boolean;
}

export const DEFAULT_PERSISTED_LAYOUT_PREFERENCES: PersistedLayoutPreferences =
  {
    sidebarCollapsed: false,
    autoCollapseSidebarInWorkspace: true,
    spaceTreeCollapsed: false,
    spaceTreeWidth: DEFAULT_SPACE_TREE_WIDTH,
    editorWidthMode: "standard",
    assetFolderCollapsed: false,
  };

export const VALID_EDITOR_WIDTH_MODES = new Set<EditorWidthMode>([
  "standard",
  "wide",
  "full",
]);

/** Clamp space tree panel width to the documented [200, 380] px bounds. */
export function clampSpaceTreeWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SPACE_TREE_WIDTH;
  return Math.min(
    MAX_SPACE_TREE_WIDTH,
    Math.max(MIN_SPACE_TREE_WIDTH, Math.round(width)),
  );
}

/** Compute clamped space tree width during pointer drag. */
export function computeDraggedSpaceTreeWidth(
  startWidth: number,
  deltaX: number,
): number {
  if (!Number.isFinite(deltaX)) return clampSpaceTreeWidth(startWidth);
  return clampSpaceTreeWidth(startWidth + deltaX);
}

/** Compute next clamped space tree width for keyboard separator navigation, or null for unhandled keys. */
export function computeSteppedSpaceTreeWidth(
  currentWidth: number,
  key: string,
): number | null {
  if (key === "ArrowLeft") {
    return clampSpaceTreeWidth(currentWidth - SPACE_TREE_KEYBOARD_STEP);
  }
  if (key === "ArrowRight") {
    return clampSpaceTreeWidth(currentWidth + SPACE_TREE_KEYBOARD_STEP);
  }
  if (key === "Home") {
    return MIN_SPACE_TREE_WIDTH;
  }
  if (key === "End") {
    return MAX_SPACE_TREE_WIDTH;
  }
  return null;
}

/** Parse serialized layout preferences with per-field validation and safe fallback. */
export function parseLayoutPreferences(
  raw: string | null,
): PersistedLayoutPreferences {
  if (!raw) return { ...DEFAULT_PERSISTED_LAYOUT_PREFERENCES };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_PERSISTED_LAYOUT_PREFERENCES };
    }
    return {
      sidebarCollapsed:
        typeof parsed.sidebarCollapsed === "boolean"
          ? parsed.sidebarCollapsed
          : DEFAULT_PERSISTED_LAYOUT_PREFERENCES.sidebarCollapsed,
      autoCollapseSidebarInWorkspace:
        typeof parsed.autoCollapseSidebarInWorkspace === "boolean"
          ? parsed.autoCollapseSidebarInWorkspace
          : DEFAULT_PERSISTED_LAYOUT_PREFERENCES.autoCollapseSidebarInWorkspace,
      spaceTreeCollapsed:
        typeof parsed.spaceTreeCollapsed === "boolean"
          ? parsed.spaceTreeCollapsed
          : DEFAULT_PERSISTED_LAYOUT_PREFERENCES.spaceTreeCollapsed,
      spaceTreeWidth:
        typeof parsed.spaceTreeWidth === "number"
          ? clampSpaceTreeWidth(parsed.spaceTreeWidth)
          : DEFAULT_PERSISTED_LAYOUT_PREFERENCES.spaceTreeWidth,
      editorWidthMode:
        typeof parsed.editorWidthMode === "string" &&
        VALID_EDITOR_WIDTH_MODES.has(parsed.editorWidthMode as EditorWidthMode)
          ? (parsed.editorWidthMode as EditorWidthMode)
          : DEFAULT_PERSISTED_LAYOUT_PREFERENCES.editorWidthMode,
      assetFolderCollapsed:
        typeof parsed.assetFolderCollapsed === "boolean"
          ? parsed.assetFolderCollapsed
          : DEFAULT_PERSISTED_LAYOUT_PREFERENCES.assetFolderCollapsed,
    };
  } catch {
    return { ...DEFAULT_PERSISTED_LAYOUT_PREFERENCES };
  }
}

/** Read persisted layout preferences from localStorage; degrades gracefully when storage is unavailable. */
export function loadLayoutPreferences(): PersistedLayoutPreferences {
  if (typeof window === "undefined") {
    return { ...DEFAULT_PERSISTED_LAYOUT_PREFERENCES };
  }
  try {
    const raw = window.localStorage.getItem(LAYOUT_PREFERENCES_STORAGE_KEY);
    return parseLayoutPreferences(raw);
  } catch {
    return { ...DEFAULT_PERSISTED_LAYOUT_PREFERENCES };
  }
}

/** Persist layout preferences to localStorage; ignores quota or privacy-mode storage errors. */
export function saveLayoutPreferences(prefs: PersistedLayoutPreferences): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      LAYOUT_PREFERENCES_STORAGE_KEY,
      JSON.stringify(prefs),
    );
  } catch {
    // 无痕模式或禁用 localStorage 时安全降级为内存态
  }
}

/** Resolve effective sidebar collapsed state considering space workspace auto-collapse and session override. */
export function resolveEffectiveSidebarCollapsed({
  sidebarCollapsed,
  autoCollapseSidebarInWorkspace,
  inSpaceWorkspace,
  workspaceSidebarOverride,
}: {
  sidebarCollapsed: boolean;
  autoCollapseSidebarInWorkspace: boolean;
  inSpaceWorkspace: boolean;
  workspaceSidebarOverride: WorkspaceSidebarOverride;
}): boolean {
  if (!inSpaceWorkspace) {
    return sidebarCollapsed;
  }
  if (workspaceSidebarOverride === "expanded") return false;
  if (workspaceSidebarOverride === "collapsed") return true;
  if (autoCollapseSidebarInWorkspace) return true;
  return sidebarCollapsed;
}

interface KeyboardTargetLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

/** Check whether keyboard focus resides inside an editable text/form control. */
export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as KeyboardTargetLike;
  const tagName =
    typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  if (el.isContentEditable === true) return true;
  const attr =
    typeof el.getAttribute === "function"
      ? el.getAttribute("contenteditable")
      : null;
  if (attr !== null && attr !== "false") return true;
  if (typeof el.closest === "function") {
    try {
      if (
        el.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
        )
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export interface SidebarShortcutEventLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  target: EventTarget | null;
}

/** Match Cmd/Ctrl + \ shortcut only when focus is outside editable inputs and ProseMirror surfaces. */
export function isSidebarCollapseShortcut(
  event: SidebarShortcutEventLike,
): boolean {
  if (!(event.metaKey || event.ctrlKey)) return false;
  if (event.altKey || event.shiftKey) return false;
  const isBackslash = event.key === "\\" || event.code === "Backslash";
  if (!isBackslash) return false;
  return !isEditableKeyboardTarget(event.target);
}
