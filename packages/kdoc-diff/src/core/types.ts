import type {
  KDocDocument,
  KdocHtmlImportWarning,
  KdocImageSourceMode,
  KdocImageSrcPolicy,
  KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import type { TiptapDocument } from "@docfabric/kdoc-tiptap";

/**
 * 与 Tiptap JSONContent 结构兼容的只读/对比节点类型，
 * 避免 `@docfabric/kdoc-diff` 引入编辑器运行时或外部类型依赖。
 */
export interface JSONContent {
  type?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  attrs?: Record<string, any> | undefined;
  content?: JSONContent[];
  marks?: {
    type: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    attrs?: Record<string, any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }[];
  text?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

export type KdocDiffViewMode = "unified" | "split" | "source";

export type KdocDiffInteractionMode = "review" | "merge";

export type KdocDiffMergeChoice = "left" | "right";

export type KdocDiffMergeDecisions = Readonly<
  Record<string, KdocDiffMergeChoice>
>;

export type KdocDiffTheme = "light" | "dark" | "auto";

export type KdocDiffSideInput =
  | {
      label: string;
      format: "kdoc";
      content: KDocDocument | Record<string, unknown>;
    }
  | {
      label: string;
      format: "tiptap";
      content: TiptapDocument | readonly JSONContent[];
    }
  | { label: string; format: "html"; content: string }
  | { label: string; blocks: readonly JSONContent[] };

export interface NormalizeDiffInputOptions extends KdocImageSrcPolicy {
  side?: "left" | "right";
  resourceAdapter?: KdocResourceAdapter | null;
  imageSourceMode?: KdocImageSourceMode;
  allowHttpImages?: boolean;
  allowRelativeImages?: boolean;
  allowSvgImages?: boolean;
  maxInlineImageBytes?: number;
  onImportWarnings?: (
    side: "left" | "right",
    warnings: readonly KdocHtmlImportWarning[],
  ) => void;
}

export interface NormalizedDiffSide {
  label: string;
  blocks: JSONContent[];
  warnings: KdocHtmlImportWarning[];
  format: "kdoc" | "tiptap" | "html" | "blocks";
}
