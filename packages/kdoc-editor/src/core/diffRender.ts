// Thin compatibility re-export from @docfabric/kdoc-diff/core (P2-T133).
// Preserves @docfabric/kdoc-editor/core callers until P2-T136 migrates admin-web.
export {
  collectKdocDiffAssetRefs,
  imageDiffCacheKey,
  renderBlockDiffHtml,
  renderSourceDiffHtml,
  renderSplitSideBlockHtml,
  safeDrawingSrc,
  safeImageSrc,
  type KdocDiffAssetRefs,
  type KdocDiffRenderOptions,
  type KdocDiffRenderSide,
  type KdocDiffResolvedAssets,
  type KdocDiffResolvedAttachment,
  type KdocDiffResolvedDocument,
  type KdocDiffResolvedDrawing,
  type KdocDiffResolvedImage,
  type KdocDiffResolvedSnippet,
} from "@docfabric/kdoc-diff/core";
