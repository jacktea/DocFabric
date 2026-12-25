export {
  BORDER_STYLES,
  BORDER_WIDTH_OPTIONS,
  CONTRACT_MAX_BORDER_WIDTH,
  CONTRACT_MAX_SPAN,
  CONTRACT_MAX_WIDTH,
  CONTRACT_MIN_BORDER_WIDTH,
  CONTRACT_MIN_WIDTH,
  DEFAULT_BORDER_COLOR,
  DEFAULT_BORDER_WIDTH,
  DEFAULT_TABLE_COL_WIDTH,
  EDITOR_DRAG_MIN_WIDTH,
  INDENT_STEP_EM,
  UNSET_BORDER,
  alignStyle,
  blockAlign,
  borderAttrsOf,
  borderCss,
  cellBackgroundStyle,
  cellWidthStyle,
  clampDragWidth,
  colorWithOpacity,
  cssRgba,
  highlightBackgroundStyle,
  highlightColor,
  imageAlign,
  indentStyle,
  isContractBorderStyle,
  isContractBorderWidth,
  isContractColor,
  isContractFontSize,
  isContractOpacity,
  isContractWidth,
  isResolvedColwidth,
  isUnsetBorder,
  isUnsetOrPartialColwidth,
  readBorder,
  safeHref,
  spannedAttribute,
  tableSpan,
  tableWidthStyle,
} from "./contract.ts";
export type { BorderAttrs, BorderState, BorderStyle } from "./contract.ts";
export { MAX_INCLUDE_DEPTH, collectBlockRefs } from "./context.ts";
export type {
  KdocApiRefResolution,
  KdocAttachmentResolution,
  KdocBlockDecoration,
  KdocBlockRefs,
  KdocDocumentResolution,
  KdocDrawingResolution,
  KdocEmbedResolution,
  KdocExcerptResolution,
  KdocExcerptTarget,
  KdocImageResolution,
  KdocIncludeResolution,
  KdocRenderContext,
  KdocRenderOptions,
  KdocSnippetResolution,
} from "./context.ts";
export { attachExcerptPopovers } from "./excerptPopover.ts";
export { activateKdocTab, attachKdocTabs } from "./tabsBehavior.ts";
export {
  isInsideKdocPopover,
  positionKdocPopover,
  repositionOpenKdocPopovers,
  resetKdocPopoverPosition,
  type PositionKdocPopoverOptions,
} from "./popoverPosition.ts";
export {
  advanceHeadingCounters,
  computeHeadingNumbers,
  formatOrderedMarker,
  normalizeHeadingLevel,
} from "./numbering.ts";
export {
  escapeHtml,
  renderBlocks,
  renderInline,
  renderKdocHtml,
} from "./render.ts";
export {
  SUPPORTED_CODE_LANGUAGES,
  highlightCode,
  normalizeCodeLanguage,
  tokenizeCode,
} from "./highlight.ts";
export type {
  CodeToken,
  CodeTokenKind,
  SupportedCodeLanguage,
} from "./highlight.ts";
export {
  CODE_CHECK_ICON_SVG,
  CODE_CHEVRON_ICON_SVG,
  CODE_COLLAPSE_ICON_SVG,
  CODE_COPY_ICON_SVG,
  CODE_WRAP_ICON_SVG,
} from "./render.ts";
export { renderLatexToHtml } from "./math.ts";
export type { LatexRenderOptions, LatexRenderResult } from "./math.ts";
export {
  KDOC_KATEX_FONT_FACES_CSS,
  KDOC_KATEX_SHADOW_CSS,
  KDOC_KATEX_VERSION,
} from "./katexAssets.ts";
export {
  KDOC_KATEX_FONT_STYLE_ATTR,
  KDOC_KATEX_FONT_STYLE_ID,
  ensureKdocKatexFonts,
} from "./katexFonts.ts";
export {
  attachKdocMermaid,
  canonicalMermaidCode,
  detectMermaidDiagramType,
  hashMermaidCodeSha256,
  mountSanitizedMermaidSvg,
  renderMermaidInBrowser,
  renderMermaidToHtml,
  renderMermaidToPng,
  sanitizeMermaidSvg,
} from "./mermaid.ts";
export type {
  MermaidDiagramTypeInfo,
  MermaidPngResult,
  MermaidRenderResult,
} from "./mermaid.ts";
export { CALLOUT_LABELS, EMBED_PROVIDER_LABELS } from "./types.ts";
export {
  KDOC_EN_LABELS,
  KDOC_ZH_LABELS,
  attachmentKindOf,
  calloutLabels,
  formatAttachmentMeta,
  formatByteSize,
  kdocUiLabels,
  type KdocUiLabels,
} from "./labels.ts";
export type {
  Json,
  KDocAlign,
  KDocDocument,
  KDocImageAlign,
  KDocMark,
  KDocNode,
} from "./types.ts";
export { revealKdocAnchor } from "./anchors.ts";
export {
  ALLOWED_INLINE_IMAGE_MIME_TYPES,
  DEFAULT_INLINE_BASE64_MAX_BYTES,
  MAX_HOST_UPLOAD_BYTES,
  createExternalUrlResourceAdapter,
  createHostUploadResourceAdapter,
  createInlineBase64ResourceAdapter,
  createResourceAdapterFromPreviewHost,
  isLoopbackHostname,
  isSafeExternalImageSrc,
  isSafeInlineImageDataUrl,
  isSafeRenderImageSrc,
  resolveImageSrcPolicy,
} from "./resourceAdapter.ts";
export type {
  ExternalImageSrcValidationOptions,
  ExternalUrlResourceAdapterOptions,
  HostAssetResolutionPayload,
  HostUploadResourceAdapterOptions,
  InlineBase64ResourceAdapterOptions,
  InlineImageDataUrlResult,
  InlineImageDataUrlValidationOptions,
  KdocAttachmentRef,
  KdocImageRef,
  KdocImageSourceMode,
  KdocImageSrcPolicy,
  KdocPreviewHostLike,
  KdocResolvedAttachment,
  KdocResolvedImage,
  KdocResourceAdapter,
  KdocUploadContext,
  KdocUploadServiceLike,
  KdocUploadedImage,
  PreviewHostResourceAdapterOptions,
} from "./resourceAdapter.ts";
export {
  MAX_STRUCTURAL_NESTING_DEPTH,
  STRUCTURAL_CONTAINERS,
  normalizeKdocNesting,
} from "./nestingNormalize.ts";
export type {
  NestingFlattenCode,
  NestingFlattenEvent,
  NestingNormalizeContext,
} from "./nestingNormalize.ts";
export {
  htmlToKdoc,
  kdocToHtml,
  kdocToHtmlAsync,
  kdocToHtmlDetailedAsync,
} from "./htmlCodec.ts";
export type {
  HtmlToKdocOptions,
  HtmlToKdocResult,
  KdocHtmlImportWarning,
  KdocHtmlImportWarningCode,
  KdocToHtmlDetailedResult,
  KdocToHtmlOptions,
} from "./htmlCodec.ts";
export {
  extractKdocSummary,
  renderKdocToMarkdown,
  rewriteRouteToMarkdownHref,
} from "./markdown.ts";
export type { KdocMarkdownOptions, KdocSummaryOptions } from "./markdown.ts";
