import { isEditableKeyboardTarget } from "../layout/layoutPreferenceModel.ts";

export const COMMAND_PALETTE_SEARCH_DEBOUNCE_MS = 200;

interface KeyboardTargetLike {
  closest?: (selector: string) => unknown;
}

export function isCommandPaletteEditableTarget(
  target: EventTarget | null,
): boolean {
  if (isEditableKeyboardTarget(target)) return true;
  if (!target || typeof target !== "object") return false;
  const el = target as KeyboardTargetLike;
  if (typeof el.closest !== "function") return false;
  try {
    return Boolean(el.closest(".ProseMirror"));
  } catch {
    return false;
  }
}

export interface CommandPaletteShortcutEventLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  target: EventTarget | null;
}

export type CommandPaletteShortcutAction = "none" | "open";

/**
 * Resolve whether a keydown should open the shell CommandPalette.
 * - Cmd/Ctrl+K outside editors opens the palette.
 * - Cmd/Ctrl+K inside inputs or ProseMirror is left to the editor (link dialog).
 * - Cmd/Ctrl+Shift+K opens everywhere, including inside the editor.
 * - Already-handled events are never hijacked.
 */
export function commandPaletteShortcutAction(
  event: CommandPaletteShortcutEventLike,
): CommandPaletteShortcutAction {
  if (event.defaultPrevented) return "none";
  if (!(event.metaKey || event.ctrlKey)) return "none";
  if (event.altKey) return "none";
  const isK = event.key.toLowerCase() === "k" || event.code === "KeyK";
  if (!isK) return "none";
  if (event.shiftKey) return "open";
  if (isCommandPaletteEditableTarget(event.target)) return "none";
  return "open";
}

export function moveCommandPaletteActiveIndex(
  current: number,
  delta: number,
  length: number,
): number {
  if (length <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : length - 1;
  return (current + delta + length) % length;
}

export function commandPaletteOptionId(index: number): string {
  return `command-palette-option-${index}`;
}

export interface CommandQuickAction {
  id:
    | "create_from_template"
    | "annotation_inbox"
    | "transfer_jobs"
    | "knowledge_assistant"
    | "theme_toggle";
  label: string;
  icon: string;
}

export interface CommandQuickActionContext {
  archived: boolean;
  canCreateDocument: boolean;
  knowledgeAssistantEnabled: boolean;
}

/** Role/archive-aware quick action cropping shared by the palette and tests. */
export function buildCommandQuickActions(
  context: CommandQuickActionContext,
): CommandQuickAction[] {
  const actions: CommandQuickAction[] = [];
  if (!context.archived && context.canCreateDocument) {
    actions.push({
      id: "create_from_template",
      label: "从模板新建文档",
      icon: "auto_stories",
    });
  }
  actions.push(
    {
      id: "annotation_inbox",
      label: "打开批注收件箱",
      icon: "inbox",
    },
    {
      id: "transfer_jobs",
      label: "打开导入导出任务",
      icon: "download",
    },
  );
  if (context.knowledgeAssistantEnabled) {
    actions.push({
      id: "knowledge_assistant",
      label: "打开知识助手",
      icon: "snippet",
    });
  }
  actions.push({
    id: "theme_toggle",
    label: "切换控制台主题",
    icon: "contrast",
  });
  return actions;
}

export function commandPaletteShortcutLabels(platform = ""): {
  primary: string;
  editor: string;
} {
  const mac = /Mac|iPhone|iPad|iPod/i.test(platform);
  return mac
    ? { primary: "⌘K", editor: "⌘⇧K" }
    : { primary: "Ctrl+K", editor: "Ctrl+Shift+K" };
}
