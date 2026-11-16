// Structural KDoc V1 types for the presentation layer. The renderer never
// re-validates the domain contract; callers supply bodies that already passed
// the formal KDoc validator (editor adapter, publication snapshot, revision).
// Keeping these local avoids a runtime dependency on the Tiptap adapter.

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export interface KDocMark {
  type: string;
  attrs?: Record<string, Json>;
}

export interface KDocNode {
  type: string;
  id?: string;
  attrs?: Record<string, Json>;
  content?: KDocNode[];
  text?: string;
  marks?: KDocMark[];
}

export interface KDocDocument {
  schema: "kdoc";
  /** V1 editorial body or the P3-T017 cross-site V2 language (P3-T019 reads). */
  version: 1 | 2;
  type: "document";
  content: KDocNode[];
}

export const CALLOUT_LABELS: Record<string, string> = {
  info: "说明",
  tip: "提示",
  warning: "警告",
  danger: "重要",
};

export const EMBED_PROVIDER_LABELS: Record<string, string> = {
  youtube: "YouTube",
  vimeo: "Vimeo",
};

/** KDoc 的 align 取值域（heading/paragraph/image）。 */
export type KDocAlign = "left" | "center" | "right" | "justify";
/** 图片块只允许水平三档。 */
export type KDocImageAlign = "left" | "center" | "right";
