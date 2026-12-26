import type { EditorialState } from "../../types.ts";

export type BoardSaveStatus =
  "idle" | "dirty" | "saving" | "saved" | "conflict" | "error";

export const BOARD_AUTO_SAVE_DEBOUNCE_MS = 1200;
export const BOARD_MAX_MODEL_BYTES = 4 * 1024 * 1024;
export const BOARD_MAX_NOTE_LENGTH = 500;
export const BOARD_MIN_ZOOM = 0.25;
export const BOARD_MAX_ZOOM = 4;
export const BOARD_ZOOM_STEP = 0.25;

export const BOARD_EDITORIAL_META: Record<
  EditorialState,
  { label: string; tone: "warning" | "info" | "success" | "neutral" }
> = {
  draft: { label: "草稿", tone: "warning" },
  in_review: { label: "审核中", tone: "info" },
  approved: { label: "已批准", tone: "success" },
  archived: { label: "已归档", tone: "neutral" },
};

export const BOARD_DECISION_LABEL: Record<string, string> = {
  submit: "提交审核",
  approve: "批准",
  return: "退回修改",
  archive: "归档",
  assign_reviewer: "指派审阅人",
};

export function clampBoardZoom(next: number): number {
  if (!Number.isFinite(next)) return 1;
  return Math.min(
    BOARD_MAX_ZOOM,
    Math.max(BOARD_MIN_ZOOM, Math.round(next * 100) / 100),
  );
}

export function boardSaveStatusLabel(status: BoardSaveStatus): string {
  switch (status) {
    case "dirty":
      return "有未保存更改";
    case "saving":
      return "正在保存草稿…";
    case "saved":
      return "草稿已保存";
    case "conflict":
      return "存在并发修改冲突";
    case "error":
      return "保存失败";
    default:
      return "就绪";
  }
}

export function shouldLoadBoardDesigner(params: {
  canEdit: boolean;
  isArchived: boolean;
  reviewMode: boolean;
}): boolean {
  return params.canEdit && !params.isArchived && !params.reviewMode;
}

export interface BoardDesignerThemeInput {
  mode: "light" | "dark";
  accentColor?: string;
}

export function buildStandaloneBoardDesignerConfig(
  theme: "light" | "dark" | BoardDesignerThemeInput,
) {
  const resolved = typeof theme === "string" ? { mode: theme } : theme;
  return {
    initialViewport: {
      fit: "content" as const,
      maxScale: 1,
    },
    theme: {
      mode: resolved.mode,
      ...(resolved.accentColor ? { accentColor: resolved.accentColor } : {}),
    },
    commandBar: {
      density: "compact" as const,
    },
    features: {
      saveCommand: false,
      modeSwitch: false,
      themeToggle: false,
      decorationPalette: true,
      inspector: true,
      contextualToolbar: true,
      undoRedo: true,
      svgExport: false,
      pngExport: false,
      schemaExport: false,
      sourceEditor: true,
      svgImport: true,
      minimap: true,
    },
  };
}

export function safeBoardExportFilename(
  title: string,
  version: number | null,
  format: "svg" | "png",
): string {
  const cleaned = title
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, "-")
    .slice(0, 80);
  const base = cleaned || "board";
  return version && version > 0
    ? `${base}-v${version}.${format}`
    : `${base}-draft.${format}`;
}

export const BOARD_STANDALONE_CHROME_CSS = `
  .shell {
    border: 0 !important;
    border-radius: 0 !important;
  }
  .command-bar {
    gap: 8px;
    padding: 6px 12px;
    background: var(--drawing-board-designer-toolbar-background, var(--db-surface));
  }
  .command-bar [aria-label="History commands"],
  .command-bar .command-title,
  .command-bar [data-command="save-template"],
  .command-bar [data-role="command-download"] {
    display: none !important;
  }
`;

export function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export interface BoardSubmitStateInput {
  canEdit: boolean;
  isArchived: boolean;
  editorialState: EditorialState;
  approvedVersion: number | null;
  hasUnapprovedChanges: boolean;
  hasLocalDirty: boolean;
}

export interface BoardSubmitState {
  canSubmit: boolean;
  hasUnapprovedChanges: boolean;
  submitReady: boolean;
  disabledReason: string;
}

/**
 * Mirrors kdoc EditorSession's `hasUnapprovedChanges` / `submitReady` rules:
 * - Only `draft` and `approved` states can submit.
 * - First submission (`approvedVersion === null`) is allowed directly without
 *   a manual snapshot step.
 * - After approval (`approvedVersion !== null`), submit stays disabled until
 *   the board draft differs from the approved revision (or has unsaved edits).
 */
export function computeBoardSubmitState(
  input: BoardSubmitStateInput,
): BoardSubmitState {
  const canSubmit =
    input.canEdit &&
    !input.isArchived &&
    (input.editorialState === "draft" || input.editorialState === "approved");
  const hasUnapprovedChanges =
    input.approvedVersion === null
      ? true
      : input.hasUnapprovedChanges || input.hasLocalDirty;
  const submitReady = canSubmit && hasUnapprovedChanges;
  const disabledReason = !canSubmit
    ? "当前状态不可提交审核"
    : !submitReady && input.approvedVersion !== null
      ? `当前内容与已批准修订 #${input.approvedVersion} 一致，修改后可再次提交审核`
      : "冻结当前画板草稿并提交审核";
  return {
    canSubmit,
    hasUnapprovedChanges,
    submitReady,
    disabledReason,
  };
}

export function shouldCreateBoardSnapshotBeforeSubmit(params: {
  latestVersion: number | null;
  latestSvgSha256: string | null;
  latestTitle: string | null;
  draftSvgSha256: string;
  draftTitle: string;
}): boolean {
  if (params.latestVersion === null) return true;
  if (!params.latestSvgSha256) return true;
  if (params.latestSvgSha256 !== params.draftSvgSha256) return true;
  if (params.latestTitle !== null && params.latestTitle !== params.draftTitle) {
    return true;
  }
  return false;
}
