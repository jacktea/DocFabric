import type { DocumentItem, SpaceItem } from "../../types.ts";

/**
 * P2-T018 quick actions of the Space Content Structure inspector.
 *
 * Pure navigation/state helpers (no React/DOM) so node:test can cover the
 * URL caliber and the archived degradation without a browser.
 */

/** State of the inspector's "进入编辑器" quick action for the selected node. */
export interface EditorEntryState {
  /** true: offer navigation; false: degrade to a read-only hint. */
  active: boolean;
  /** Degradation reason (the editor's existing read-only banner wording). */
  hint: string;
}

/**
 * Archived Space/document freezes editing while reading stays available
 * (AGENTS.md archival semantics). Per-document edit permission is not known
 * at the structure page; after navigation the editor degrades through its
 * existing read-only banner ("只读 · 当前没有编辑权限"), so no decision is
 * invented here.
 */
export function editorEntryState(
  space: SpaceItem,
  doc: DocumentItem,
): EditorEntryState {
  if (space.lifecycle === "archived" || doc.editorialState === "archived")
    return {
      active: false,
      hint: "已归档 · 文档、空间或项目已冻结，只读查看",
    };
  return { active: true, hint: "" };
}

export interface EditorNavigationOptions {
  projectId: string;
  documentId: string;
  locale: string;
  /** Active Structure Context: the membership clicked in the tree (基线 §3). */
  context?: string | null;
  /** fixture/demo mode only; the real mode must never be polluted. */
  demo?: boolean;
  /** Read-only preview of the latest WorkingCopy (mode=preview). */
  preview?: boolean;
}

/**
 * Working navigation caliber of DocumentManagementView.openDocument:
 * #/project/{projectId}/documents?documentId=..&locale=.. — demo=editor is
 * appended in fixture mode only, mode=preview requests the read-only draft
 * view, and the tree membership rides along as the Active Context.
 */
export function buildEditorHash(options: EditorNavigationOptions): string {
  const demoParam = options.demo ? "&demo=editor" : "";
  const previewParam = options.preview ? "&mode=preview" : "";
  const contextParam = options.context
    ? `&context=${encodeURIComponent(options.context)}`
    : "";
  return (
    `/project/${options.projectId}/documents` +
    `?documentId=${encodeURIComponent(options.documentId)}` +
    `&locale=${encodeURIComponent(options.locale || "zh-CN")}` +
    `${demoParam}${previewParam}${contextParam}`
  );
}
