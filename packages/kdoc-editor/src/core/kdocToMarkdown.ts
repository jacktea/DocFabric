// Thin compatibility re-export from @docfabric/kdoc-diff/core (P2-T133).
// Preserves @docfabric/kdoc-editor/core callers until P2-T136 migrates admin-web.
export {
  buildKdocSourceDiff,
  kdocBlocksToMarkdown,
  kdocNodeToMarkdown,
  kdocToMarkdown,
  type KdocSourceDiffCollapsedGroup,
  type KdocSourceDiffLine,
  type KdocSourceDiffOptions,
  type KdocSourceDiffResult,
  type KdocSourceDiffSegment,
  type KdocToMarkdownOptions,
} from "@docfabric/kdoc-diff/core";
