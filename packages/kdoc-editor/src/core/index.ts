// Framework-agnostic KDoc editor core. Hosts may import this subpath directly;
// the package root (`@docfabric/kdoc-editor`) exposes only `KdocEditor`.
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { canMoveBlockAt as canMoveBlockInParentAt } from "./blockMenu.ts";
import { canMoveBlockAt as canMoveBlockByPermissionAt } from "./blockPermission.ts";
export * from "./services.ts";
export * from "./assetPreviewStore.ts";
export * from "./extensions.ts";
export * from "./blockInsert.ts";
export {
  CONVERT_GRID_ENTRIES,
  INSERT_BASIC_ORDER,
  allowedConvertTargetsAt,
  blockTypeIcon,
  blockTypeTone,
  copyBlockToClipboard,
  deleteBlockTransaction,
  duplicateBlockTransaction,
  filterInsertItemsForPos,
  groupInsertItems,
  isBasicEditableBlockType,
  isEmptyParagraphBlock,
  moveBlockTransaction,
  serializeBlockForClipboard,
  type BlockMenuIconName,
  type ConvertGridEntry,
  type InsertItemTone,
  type InsertMenuEntry,
} from "./blockMenu.ts";
export {
  BLOCK_PERMISSION_BYPASS_META,
  BLOCK_PERMISSION_MOVE_META,
  BLOCK_PERMISSION_SESSION_IDS_META,
  blockPermissionPluginKey,
  canDeleteBlockAt,
  canEditBlockAt,
  canInsertAtPos,
  canInsertChildAt,
  clearEditorHistory,
  createBlockPermissionPlugin,
  getBlockPermissionVersion,
  resolveBlockPermissionAt,
  setBlockPermissions,
  subscribeBlockPermissionSync,
  type BlockChromeAdapter,
  type BlockChromeContext,
  type BlockCreatedEvent,
  type BlockPermissionBypassSource,
  type BlockPermissionDeniedEvent,
  type BlockPermissionMoveMeta,
  type BlockPermissionPluginOptions,
  type BlockPermissionPluginState,
  type SectionLifecycleEvent,
} from "./blockPermission.ts";
export function canMoveBlockAt(
  doc: ProseMirrorNode,
  pos: number,
  direction: "up" | "down",
): boolean;
export function canMoveBlockAt(state: EditorState, pos: number): boolean;
export function canMoveBlockAt(
  docOrState: ProseMirrorNode | EditorState,
  pos: number,
  direction?: "up" | "down",
): boolean {
  if ("doc" in docOrState) {
    return canMoveBlockByPermissionAt(docOrState, pos);
  }
  return canMoveBlockInParentAt(docOrState, pos, direction ?? "up");
}
export * from "./blockRail.ts";
export * from "./domVisibility.ts";
export * from "./domRoot.ts";
export * from "./valueCodec.ts";
export * from "./nestedBlockRail.ts";
export * from "./nestingPolicy.ts";
export * from "./insertAnchorHighlight.ts";
export * from "./diff.ts";
export * from "./diffRender.ts";
export * from "./kdocToMarkdown.ts";
export * from "./blockTransform.ts";
export * from "./insertAnchor.ts";
export * from "./dragReorder.ts";
export * from "./slashMenu.ts";
export * from "./floatingPosition.ts";
export * from "./bubbleContext.ts";
export * from "./imageCrop.ts";
export * from "./blockFormat.ts";
export * from "./classicToolbar.ts";
export * from "./listNumbering.ts";
export * from "./headingNumbering.ts";
export * from "./blockFold.ts";
export * from "./numberingPopover.ts";
export * from "./blockLink.ts";
export * from "./blockHighlight.ts";
export * from "./trailingLine.ts";
export * from "./toc.ts";
export * from "./clipboardPaste.ts";
export * from "./markdownPaste.ts";
export * from "./markdownInput.ts";
export * from "./border.ts";
export * from "./color.ts";
export * from "./tableDisplay.ts";
export * from "./tableCommands.ts";
export * from "./tableColumnResize.ts";
export * from "./tableTextCommands.ts";
export * from "./columnsCommands.ts";
export * from "./columnsNodeView.ts";
export * from "./taskItem.ts";
export * from "./imageResize.ts";
export * from "./imageUpload.ts";
export * from "./imageImport.ts";
export * from "./imageDisplay.ts";
export * from "./attachmentDisplay.ts";
export * from "./kdocPreview.ts";
export * from "./documentIncludeState.ts";
export * from "./kdocRefNodeViews.ts";
export * from "./tabsNodeView.ts";
export * from "./calloutNodeView.ts";
export * from "./tableNodeView.ts";
export * from "./imageNodeView.ts";
export * from "./attachmentNodeView.ts";
export * from "./mathNodeView.ts";
export * from "./mermaidNodeView.ts";
export * from "./drawingNodeView.ts";
export * from "./codeHighlight.ts";
export * from "./codeBlockNodeView.ts";
export * from "./aiAuthoring.ts";
export * from "./annotationAnchor.ts";
export * from "./annotationHighlight.ts";
export * from "./snippetCopy.ts";
export * from "./shortcuts.ts";
export * from "./documentReplace.ts";
export {
  ALLOWED_INLINE_IMAGE_MIME_TYPES,
  DEFAULT_INLINE_BASE64_MAX_BYTES,
  MAX_HOST_UPLOAD_BYTES,
  createExternalUrlResourceAdapter,
  createHostUploadResourceAdapter,
  createInlineBase64ResourceAdapter,
  createResourceAdapterFromPreviewHost,
  htmlToKdoc,
  isLoopbackHostname,
  isSafeExternalImageSrc,
  isSafeInlineImageDataUrl,
  isSafeRenderImageSrc,
  kdocToHtml,
  kdocToHtmlAsync,
  kdocToHtmlDetailedAsync,
  normalizeKdocNesting,
  resolveImageSrcPolicy,
} from "@docfabric/kdoc-renderer";
export type {
  ExternalImageSrcValidationOptions,
  ExternalUrlResourceAdapterOptions,
  HostAssetResolutionPayload,
  HostUploadResourceAdapterOptions,
  HtmlToKdocOptions,
  HtmlToKdocResult,
  InlineBase64ResourceAdapterOptions,
  InlineImageDataUrlResult,
  InlineImageDataUrlValidationOptions,
  KdocHtmlImportWarning,
  KdocHtmlImportWarningCode,
  KdocImageSrcPolicy,
  KdocPreviewHostLike,
  KdocToHtmlDetailedResult,
  KdocToHtmlOptions,
  KdocUploadServiceLike,
  NestingFlattenCode,
  NestingFlattenEvent,
  NestingNormalizeContext,
  PreviewHostResourceAdapterOptions,
} from "@docfabric/kdoc-renderer";
export * from "@docfabric/kdoc-tiptap/permissions";
export * from "@docfabric/kdoc-tiptap/compose";
