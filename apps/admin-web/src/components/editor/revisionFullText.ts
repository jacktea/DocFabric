import type { Revision } from "../../services/editorService.ts";

// P2-T022: revision full-text read-only view. Pure helpers shared by the
// RevisionReview canvas and its unit tests. The full-text view renders the
// exact immutable Revision's own KDoc body blocks through the component's
// existing read-only block pipeline — never a WorkingCopy, never an editable
// Tiptap instance and never a save path.

export type ReviewViewMode = "diff" | "full";

/**
 * Deep-link view selector for the review route (`mode=review&view=full`).
 * Only the exact value "full" opens the full-text view; every other value —
 * including an absent parameter — keeps the historical diff view.
 */
export function parseReviewViewParam(
  value: string | null | undefined,
): ReviewViewMode {
  return value === "full" ? "full" : "diff";
}

/** Parse the whole location hash for the review view deep link. */
export function reviewViewFromHash(hash: string): ReviewViewMode {
  const params = new URLSearchParams(hash.split("?")[1] ?? "");
  return parseReviewViewParam(params.get("view"));
}

/**
 * The full-text canvas renders exactly this: the immutable Revision's own
 * KDoc body blocks. A missing comparison base never blocks or alters it
 * (e.g. the deep-linked revision #1 has no base), and a missing exact
 * revision yields no blocks at all — never another revision's content.
 */
export function revisionFullTextBlocks(
  rev: Revision | null | undefined,
): unknown[] {
  return rev?.body?.content ?? [];
}

export interface FullTextBlockVM {
  /** Stable KDoc block id; positional fallback only for id-less blocks. */
  key: string;
  /** 1-based position in the revision body. */
  index: number;
  type: string;
  block: unknown;
}

/** View models the full-text canvas maps over — one per body block, in order. */
export function fullTextBlockVMs(
  rev: Revision | null | undefined,
): FullTextBlockVM[] {
  return revisionFullTextBlocks(rev).map((block, i) => {
    const b = block as { id?: unknown; type?: unknown } | null;
    return {
      key: b?.id != null ? String(b.id) : `index-${i}`,
      index: i + 1,
      type: typeof b?.type === "string" ? b.type : "unknown",
      block,
    };
  });
}

const FULL_TEXT_BLOCK_LABELS: Record<string, string> = {
  heading: "标题",
  paragraph: "段落",
  bulletList: "无序列表",
  orderedList: "有序列表",
  listItem: "列表项",
  codeBlock: "代码示例",
  callout: "提示标注",
  blockquote: "引用",
  table: "数据表格",
  taskList: "待办列表",
  taskItem: "待办事项",
  image: "图片素材",
  mathBlock: "数学公式",
  mermaidBlock: "Mermaid 图表",
  snippetRef: "片段引用",
  horizontalRule: "分隔线",
};

/** Neutral block-type label for the full-text block cards. */
export function fullBlockTypeLabel(type: string): string {
  return FULL_TEXT_BLOCK_LABELS[type] ?? type;
}
