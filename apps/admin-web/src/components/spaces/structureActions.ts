import type { DocumentItem, SpaceItem } from "../../types.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";

/**
 * Pure navigation/state helpers for Space workspace & deep links.
 */

export interface EditorEntryState {
  active: boolean;
  hint: string;
}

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
  spaceId?: string | null;
  documentId: string;
  locale: string;
  demo?: boolean;
  preview?: boolean;
  review?: boolean;
  blockId?: string | null;
  referenceType?: string | null;
  targetId?: string | null;
  anchor?: string | null;
  intent?: string | null;
}

/**
 * Construct canonical space-workspace document hash when spaceId is known, or
 * backwards-compatible #/projects/{projectId}/documents/{documentId} deep link
 * when only documentId is available (resolved seamlessly into Space workspace).
 */
export function buildEditorHash(options: EditorNavigationOptions): string {
  return buildSpaceDocHash({
    projectId: options.projectId,
    spaceId: options.spaceId,
    documentId: options.documentId,
    locale: options.locale || "zh-CN",
    demo: options.demo ? "editor" : false,
    preview: options.preview,
    review: options.review,
    blockId: options.blockId,
    referenceType: options.referenceType,
    targetId: options.targetId,
    anchor: options.anchor,
    intent: options.intent,
  });
}
