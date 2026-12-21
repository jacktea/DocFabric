// 桌面宿主快捷键匹配与去重工具（零 React / 零 DOM 依赖，便于纯 Node 单测）。
// 覆盖 KdocEditor.handleKeyDown、extensions.ts addKeyboardShortcuts 与 ClassicToolbar 捕获监听，
// 保证同一原生 KeyboardEvent 最多触发一次 onHostShortcut(shortcut, event)。

export type KdocHostShortcutHandler = (
  shortcut: string,
  event: KeyboardEvent,
) => void;

export interface ParsedShortcut {
  mod: boolean;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

const dispatchedEvents = new WeakSet<object>();

function normalizeKeyToken(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return "";
  switch (lower) {
    case "esc":
      return "escape";
    case "space":
    case "spacebar":
      return " ";
    case "return":
      return "enter";
    case "left":
      return "arrowleft";
    case "right":
      return "arrowright";
    case "up":
      return "arrowup";
    case "down":
      return "arrowdown";
    default:
      return lower;
  }
}

/**
 * 解析快捷键描述符（支持 `-` 或 `+` 分隔，如 `"Mod-k"`、`"Mod+Shift+P"`、`"Ctrl-s"`、`"Escape"`）。
 */
export function normalizeShortcutDescriptor(
  shortcut: string,
): ParsedShortcut | null {
  if (typeof shortcut !== "string") return null;
  const trimmed = shortcut.trim();
  if (!trimmed) return null;

  const parts =
    trimmed === "+" || trimmed === "-"
      ? [trimmed]
      : trimmed
          .split(/[-+]+/)
          .map((part) => part.trim())
          .filter(Boolean);
  if (parts.length === 0) return null;

  let mod = false;
  let meta = false;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let key = "";

  for (let i = 0; i < parts.length; i += 1) {
    const token = parts[i].toLowerCase();
    const isLast = i === parts.length - 1;
    if (!isLast || parts.length > 1) {
      if (token === "mod" || token === "cmdorctrl" || token === "primary") {
        mod = true;
        continue;
      }
      if (token === "meta" || token === "cmd" || token === "command") {
        meta = true;
        continue;
      }
      if (token === "ctrl" || token === "control") {
        ctrl = true;
        continue;
      }
      if (token === "alt" || token === "option") {
        alt = true;
        continue;
      }
      if (token === "shift") {
        shift = true;
        continue;
      }
    }
    if (!isLast) return null;
    key = normalizeKeyToken(parts[i]);
  }

  if (!key) return null;
  return { mod, meta, ctrl, alt, shift, key };
}

function eventPhysicalKeyFallback(event: KeyboardEvent): string {
  const code = typeof event.code === "string" ? event.code : "";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  return "";
}

function modifiersMatch(event: KeyboardEvent, spec: ParsedShortcut): boolean {
  const hasMeta = Boolean(event.metaKey);
  const hasCtrl = Boolean(event.ctrlKey);
  const hasAlt = Boolean(event.altKey);
  const hasShift = Boolean(event.shiftKey);

  if (spec.alt !== hasAlt || spec.shift !== hasShift) return false;

  if (spec.mod) {
    if (spec.meta && !hasMeta) return false;
    if (spec.ctrl && !hasCtrl) return false;
    if (!spec.meta && !spec.ctrl) {
      // Mod matches either Meta (macOS Cmd) or Ctrl (Windows/Linux), not both unless specified.
      return hasMeta !== hasCtrl;
    }
    return true;
  }

  return spec.meta === hasMeta && spec.ctrl === hasCtrl;
}

/**
 * 检查原生键盘事件是否命中 `ignoredShortcuts`；命中时返回原始配置字符串。
 * 修饰键严格精确匹配，避免 `Mod-Shift-k` 误命中 `Mod-k`。
 */
export function matchIgnoredShortcut(
  event: KeyboardEvent,
  ignoredShortcuts?: readonly string[],
): string | null {
  if (!ignoredShortcuts || ignoredShortcuts.length === 0) return null;
  const eventKey = normalizeKeyToken(
    typeof event.key === "string" ? event.key : "",
  );
  const altFallback = event.altKey ? eventPhysicalKeyFallback(event) : "";

  for (const raw of ignoredShortcuts) {
    const spec = normalizeShortcutDescriptor(raw);
    if (!spec) continue;
    if (!modifiersMatch(event, spec)) continue;
    if (eventKey === spec.key) return raw;
    if (altFallback && altFallback === spec.key) return raw;
  }
  return null;
}

function parsedShortcutsEqual(a: ParsedShortcut, b: ParsedShortcut): boolean {
  return (
    a.key === b.key &&
    a.alt === b.alt &&
    a.shift === b.shift &&
    a.mod === b.mod &&
    a.meta === b.meta &&
    a.ctrl === b.ctrl
  );
}

/**
 * 判断 ProseMirror / Tiptap 注册的快捷键键名（如 `"Mod-b"`、`"Mod-Alt-0"`）是否在忽略列表中。
 */
export function isRegisteredShortcutIgnored(
  registeredKey: string,
  ignoredShortcuts?: readonly string[],
): boolean {
  if (!ignoredShortcuts || ignoredShortcuts.length === 0) return false;
  const target = normalizeShortcutDescriptor(registeredKey);
  if (!target) return false;
  for (const raw of ignoredShortcuts) {
    const candidate = normalizeShortcutDescriptor(raw);
    if (candidate && parsedShortcutsEqual(target, candidate)) {
      return true;
    }
  }
  return false;
}

/**
 * 对同一原生 KeyboardEvent 去重触发 `onHostShortcut`，防止捕获期、handleKeyDown 与 keymap 重复上报。
 */
export function dispatchHostShortcutOnce(
  shortcut: string,
  event: KeyboardEvent,
  handler?: KdocHostShortcutHandler,
): void {
  if (!handler || !shortcut) return;
  if (typeof event === "object" && event !== null) {
    if (dispatchedEvents.has(event)) return;
    dispatchedEvents.add(event);
  }
  handler(shortcut, event);
}
