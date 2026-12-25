import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { EditorContent } from "@tiptap/react";
import {
  Button,
  DialogBody,
  DialogFooter,
  Input,
  KdocEditorPortalContext,
  KdocEditorIsolateThemeContext,
  KdocEditorThemeContext,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./chrome/EditorPrimitives.tsx";
import type { Editor, JSONContent } from "@tiptap/core";
import {
  KDOC_ZH_LABELS,
  detectMermaidDiagramType,
  kdocUiLabels,
  type KdocImageSourceMode,
  type KdocImageSrcPolicy,
  type KdocResourceAdapter,
  type KdocUiLabels,
} from "@docfabric/kdoc-renderer";
import type { KDocDocument } from "@docfabric/kdoc-tiptap";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { closeHistory, undo, redo } from "@tiptap/pm/history";
import { shortId } from "../core/shortId.ts";
import {
  allowedConvertTargetsAt,
  annotationHighlightKey,
  applyAiPreviewToEditor,
  applyInlineMathTransaction,
  applyTextStyle,
  applyWholeDocumentKdocToEditor,
  blockAlignOf,
  blockContent,
  blockHighlightKey,
  blockPermissionPluginKey,
  bubbleView,
  canEditBlockAt,
  canInsertBlockKindAt,
  canMoveBlockAt,
  captureAiAnchor,
  changeIndent,
  clearEditorHistory,
  closeActiveNumberingPopover,
  collapseAiSelection,
  columnsMetrics,
  computeInitialTableColumnWidths,
  contentForEditor,
  convertMathBlockToInlineTransaction,
  copyBlockToClipboard,
  createAttachmentDisplayRef,
  createExternalUrlResourceAdapter,
  createImageDisplayRef,
  createTableContent,
  currentTableBorder,
  deleteBlockTransaction,
  describeUploadFailure,
  detectEditorValueFormat,
  distributeTableColumnsEvenly,
  DOCUMENT_INCLUDE_UPDATE_META,
  duplicateBlockTransaction,
  editorJSON,
  EXTERNAL_IMAGE_IMPORT_CONCURRENCY,
  extractAnnotationAnchorFromSelection,
  extractBlockAnnotationAnchor,
  extractDataUriImageFile,
  extractDocumentToc,
  extractDocumentTocFromJson,
  findNearestScrollParent,
  fontSizeOptions,
  getActiveElementInRoot,
  getAnnotationHighlightState,
  getDocumentIncludeResolvedMap,
  getImageImportSlotPos,
  HEADING_NUMBERING_REFRESH_META,
  highlightColor,
  imageAlignAttr,
  imageAlignLabels,
  imageAlignOf,
  imageAligns,
  imageImportPluginKey,
  insertKdocBlock,
  insertKinds as coreInsertKinds,
  isContractOpacity,
  isConvertibleBlock,
  isSafeRenderImageSrc,
  matchIgnoredShortcut,
  dispatchHostShortcutOnce,
  resolveBlockPermissionAt,
  setBlockPermissions,
  subscribeBlockPermissionSync,
  type BlockChromeAdapter,
  type BlockChromeContext,
  type BlockCreatedEvent,
  type BlockPermissionConfig,
  type BlockPermissionDeniedEvent,
  type KdocStructureConstraint,
  type SectionLifecycleEvent,
  moveBlockTransaction,
  newBlockId,
  normalizeEditorInputToTiptap,
  normalizeIndent,
  openInlineMathCreationPopover,
  planBlockConvert,
  planSnippetCopyInsertTransaction,
  planSnippetDetachTransaction,
  replaceKdocDocumentInEditor,
  resolveDefaultInsertWidth,
  resolveImageInsertPos,
  resolveImageSrcPolicy,
  resolvePortalContainer,
  type KdocHostShortcutHandler,
  type ReplaceDocumentOptions,
  type ScrollToBlockOptions,
  resolvedAnnotationSignature,
  revealTabSection,
  safeNodeAt,
  scrollToAnnotationInEditor,
  scrollToDraftAnnotationInEditor,
  selectionDeepestBlockPos,
  selectOrConvertInlineMath,
  setAiAnchorHighlight,
  setAiLiveStream,
  setAlign,
  setAnnotationHighlightState,
  setDocumentLiveStream,
  setTableBorder,
  supportsBlockAiMenu,
  syncCalloutTitlesInRoot,
  tableMetrics,
  tableScrollTabIndexKey,
  tiptapJsonToHtml,
  tiptapJsonToHtmlAsync,
  tiptapJsonToKdocDocument,
  kdocDocumentToHtml,
  tocItemsEqual,
  toggleTableHeaderColumn,
  toggleTableHeaderRow,
  UNSET_BORDER,
  validateUploadFile,
  type AiApplyMode,
  type AiTriggerMode,
  type AnnotationAnchor,
  type AnnotationClickHit,
  type AnnotationSelectContext,
  type AnnotationThreadInput,
  type AttachmentActions,
  type AttachmentDisplayRef,
  type BlockAlign,
  type BlockConvertTarget,
  type BlockInsertPlacement,
  type CapturedAiAnchor,
  type ClassicHostCapabilities,
  type DocumentTocItem,
  type EditorBlockRestriction,
  type ImageAlign,
  type ImageAssetSizeHint,
  type ImageDisplayRef,
  type InlineHighlightTarget,
  type KdocAiAction,
  type KdocEditorAiAssistant,
  type KdocEditorInput,
  type KdocEditorPreset,
  type KdocEditorTheme,
  type KdocEditorValue,
  type KdocEditorValueFormat,
  type KdocEditorVariant,
  type KdocHtmlImportWarning,
  type KdocPreviewHostRef,
  type PastedExternalImage,
  type ResolvedAnnotationAnchor,
  type SnippetCopyResult,
} from "../core/index.ts";
import { AiAuthoringPanel } from "./chrome/AiAuthoringPanel.tsx";
import {
  BlockHandleMenu,
  type TableMenuControls,
} from "./chrome/BlockHandleMenu.tsx";
import { TextColorControl } from "./chrome/ColorPickerPanels.tsx";
import { DocumentToc } from "./chrome/DocumentToc.tsx";
import { EditorDialog } from "./chrome/EditorDialog.tsx";
import { EditorIcon } from "./chrome/EditorIcon.tsx";
import { IconButton } from "./chrome/IconButton.tsx";
import {
  ImageCropModal,
  type ImageCropTarget,
} from "./chrome/ImageCropModal.tsx";
import {
  ImageLightbox,
  type ImageLightboxTarget,
} from "./chrome/ImageLightbox.tsx";
import { LinkPreviewPopover } from "./chrome/LinkPreviewPopover.tsx";
import { TablePopToolbar } from "./chrome/TablePopToolbar.tsx";
import { ColumnPopToolbar } from "./chrome/ColumnPopToolbar.tsx";
import {
  BlockEditorShell,
  type BlockMenuRenderParams,
  type SelectionBubbleRenderParams,
} from "./BlockEditorShell.tsx";
import { ClassicEditorShell } from "./ClassicEditorShell.tsx";
import {
  documentLinkRequest,
  documentLinkSelection,
  removeDocumentLink,
  type DocumentLinkRequest,
} from "../core/documentLinks.ts";
import { useKdocEditor } from "./useKdocEditor.ts";

export type { DocumentLinkRequest } from "../core/documentLinks.ts";
export type { SnippetCopyResult } from "../core/snippetCopy.ts";
export type { KdocEditorPreset, KdocEditorVariant } from "../core/index.ts";
export type {
  KdocHostShortcutHandler,
  KdocImageSrcPolicy,
  ReplaceDocumentOptions,
  ScrollToBlockOptions,
};
export type {
  AttachmentActions,
  EditorBlockRestriction,
  ImageAssetSizeHint,
  KdocEditorInput,
  KdocEditorTheme,
  KdocEditorValue,
  KdocEditorValueFormat,
  KdocHtmlImportWarning,
} from "../core/index.ts";
export type {
  KdocImageSourceMode,
  KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
export type {
  KdocAiAction,
  KdocAiAuthoringRequest,
  KdocAiContextMeta,
  KdocAiScope,
  KdocAiStreamHandlers,
  KdocAiTone,
  KdocEditorAiAssistant,
} from "../core/aiAuthoring.ts";
export type {
  AnnotationAnchor,
  AnnotationAnchorContext,
  AnnotationAnchorContextSource,
  AnnotationBlockAnchor,
  AnnotationHighlightRange,
  AnnotationTextRangeAnchor,
  AnnotationThreadInput,
  AnnotationThreadStatus,
  ResolvedAnnotationAnchor,
  ResolvedAnnotationState,
  ResolvedAnnotationTier,
} from "../core/annotationAnchor.ts";
export type {
  AnnotationClickHit,
  AnnotationSelectContext,
} from "../core/annotationHighlight.ts";

export type AnnotationCreateSource =
  | "selection_bubble"
  | "block_menu"
  | "image_bubble"
  | "attachment_bubble"
  | "code_block_bar"
  | "table_toolbar"
  | "block_toolbar";

export interface AnnotationCreateRequest {
  anchor: AnnotationAnchor;
  source: AnnotationCreateSource;
  blockId?: string | null;
}

export type KdocEditorMode = "edit" | "preview";

/** 插入菜单条目：与核心 `insertKinds` 同构，宿主可传入受限集合。 */
export type KdocInsertKind = readonly [kind: string, label: string];

export interface KdocEditorChrome {
  blockRail?: boolean;
  blockMenu?: boolean;
  /** 块上方上下文浮动工具栏（Callout/折叠块/标签页/公式/Mermaid/附件/复用片段）。 */
  blockToolbar?: boolean;
  /** 表格外缘行列导轨与拖拽/快捷插行插列辅助控件（TableInsertGuide）。 */
  tableGuide?: boolean;
  slashMenu?: boolean;
  selectionBubble?: boolean;
  drag?: boolean;
  uploadOverlay?: boolean;
  imageLightbox?: boolean;
  imageCrop?: boolean;
  /** 是否显示浮动可折叠文档目录（默认 false；编辑与预览均受此开关控制）。 */
  toc?: boolean;
}

/** 宿主选择器请求：引擎只发请求并保留插入锚点，结果经 handle 回填。 */
export interface KdocAssetRequest {
  kind: "image" | "attachment";
  mode: "insert" | "replace";
  /** 当前锚块 ID；replace 时为被替换块的 ID。 */
  blockId: string | null;
  assetId?: string;
  altText?: string;
}

export interface KdocEditorProps {
  /** 编辑器初始/受控输入（支持 Tiptap JSON / KDoc V1 / sanitized HTML 字符串）。 */
  value?: KdocEditorInput;
  /** 非受控初始内容；未传 `value` 时使用。 */
  defaultValue?: KdocEditorInput;
  /** 显式指定输入格式；缺省时按结构自动识别，HTML 字符串请传入 `"html"`。 */
  valueFormat?: KdocEditorValueFormat;
  /** `valueFormat` 的等价别名，兼容规格输入口径。 */
  inputFormat?: KdocEditorValueFormat;
  onChange?: (value: JSONContent) => void;
  /** 多格式变更回调：同步返回 `{ kdoc, tiptap, html }`。 */
  onValueChange?: (value: KdocEditorValue) => void;
  onKdocChange?: (value: KDocDocument) => void;
  onHtmlChange?: (html: string) => void;
  /** HTML 导入时的降级/过滤告警列表。 */
  onImportWarnings?: (warnings: readonly KdocHtmlImportWarning[]) => void;
  /** 编辑器实例挂载就绪回调。 */
  onReady?: () => void;
  editable?: boolean;
  mode?: KdocEditorMode;
  /** 主题："light" | "dark" | "auto"。 */
  theme?: KdocEditorTheme;
  /** 强制隔离宿主 `--console-*` 变量（配合 `theme="light"` 使用内置默认浅色字面量；深色 Light DOM 宿主内嵌 `theme="light"` 时会自动隔离，Shadow DOM 或自定义浅色宿主强制白底时可显式开启）。 */
  isolateTheme?: boolean;
  /** 编辑器交互外壳模式：默认 "block" 保持向后兼容，支持 "classic" 传统富文本模式。 */
  variant?: KdocEditorVariant;
  /** 传统富文本模式下的能力预设：默认 "classic-standard"，支持 "classic-full"。 */
  preset?: KdocEditorPreset;
  /** 传统模式下顶部工具栏是否吸顶（默认 true）。 */
  stickyHeader?: boolean;
  /** 可选工具栏宽度覆写（用于响应式调试与受控断点）。 */
  toolbarWidth?: number;
  restriction?: EditorBlockRestriction;
  ariaLabel?: string;
  /** 文档语言标识：驱动空文档提示与 Callout 等块级内置标签的 i18n 渲染；缺省使用中文。 */
  locale?: string;

  /** 统一外部资源适配器；独立嵌入场景可替代 imageDisplay / attachmentDisplay / previewHost。 */
  resourceAdapter?: KdocResourceAdapter;
  /** 图片来源策略：DocFabric 宿主默认 "asset-only"，独立无宿主场景默认 "external-allowed"。 */
  imageSourceMode?: KdocImageSourceMode;
  /** 仅放行回环地址（127.0.0.1 / [::1] / localhost）的 http:// 图片地址，默认 false。 */
  allowLoopbackHttp?: boolean;
  /** 显式放行的自定义图片协议白名单（如 ["mygo"]）；仍严格拦截 javascript:/vbscript:/file:。 */
  allowedImageSchemes?: readonly string[];
  /** 交由宿主窗口处理的快捷键列表（如 ["Mod-k", "Mod-p", "Mod-s"]）。 */
  ignoredShortcuts?: readonly string[];
  /** 编辑器内命中 ignoredShortcuts 时的宿主回调（同一原生 KeyboardEvent 最多触发一次）。 */
  onHostShortcut?: KdocHostShortcutHandler;

  imageDisplay?: ImageDisplayRef;
  attachmentDisplay?: AttachmentDisplayRef;
  attachmentActions?: { current: AttachmentActions | null };
  previewHost?: KdocPreviewHostRef;

  insertKinds?: readonly KdocInsertKind[];
  snippetApproved?: Record<string, number[] | null>;
  /** 粘贴/拖入/上传按钮的直传入口；未接线时隐藏上传菜单项。 */
  uploadImage?: (file: File) => Promise<{
    assetId: string;
    assetVersion: number;
    mediaType?: string;
    width?: number;
    height?: number;
  }>;
  /** 粘贴外部网页图片时的服务端抓取与入库入口。 */
  importExternalImage?: (input: { url: string; altText?: string }) => Promise<{
    assetId: string;
    assetVersion: number;
    mediaType?: string;
    width?: number;
    height?: number;
  }>;

  onRequestAsset?: (request: KdocAssetRequest) => void;
  onRequestDocumentRef?: (blockId: string) => void;
  documentLinkProject?: string;
  onRequestDocumentLink?: (request: DocumentLinkRequest) => void;
  onRequestSnippetRef?: (blockId: string) => void;
  onDetachSnippetRef?: (
    blockId: string,
    snippetId: string,
    revision: number,
    body: KDocDocument,
  ) => void;
  onOpenSnippet?: (snippetId: string, locale: string) => void;
  onCopyBlockLink?: (blockId: string) => void;
  onDownloadAttachment?: (assetId: string) => void;

  /** 内容重建依赖：宿主恢复缓存/重载时变更即可重建编辑器。 */
  resetKey?: unknown;
  chrome?: KdocEditorChrome;
  className?: string;
  emptyHint?: string;
  /** 显示期定位（宿主从 URL 解析）；引擎不读取浏览器地址栏状态。 */
  highlightBlockId?: string | null;
  /**
   * P8-T008：与 highlightBlockId 配套的行内目标上下文（治理「定位」深链）。
   * 闪烁窗口内对块内承载引用的文本/行内节点施加 inline decoration；仅在
   * highlightBlockId 存在时生效，无匹配回退纯块级。宿主需保持其引用稳定
   * （如按 hash useMemo），否则闪烁 effect 会在每次重渲染时重启。
   */
  highlightInlineTarget?: InlineHighlightTarget | null;
  /** 可选行内 AI 写作/改写配置；未传入或 enabled=false 时保持零 UI 变化。 */
  aiAssistant?: KdocEditorAiAssistant;
  /** P2-T117：纯外置批注线程列表（只读渲染视图层高亮，不进 KDoc JSON）。 */
  annotations?: readonly AnnotationThreadInput[];
  /**
   * 正在起草的新批注锚点：点击气泡「批注」后宿主应原样回传，编辑器会用
   * 临时视图高亮保持选中范围可见；提交/取消时置空即可清除。不写入 KDoc。
   */
  draftAnnotationAnchor?: AnnotationAnchor | null;
  /** 当前激活（高亮聚焦并自动滚动）的批注线程 ID。 */
  activeAnnotationThreadId?: string | null;
  /** 可选：临时聚焦的已解决批注线程 ID。 */
  focusedResolvedAnnotationThreadId?: string | null;
  /** 从划词气泡或非文本块入口发起新批注时触发。 */
  onRequestCreateAnnotation?: (request: AnnotationCreateRequest) => void;
  /** 点击正文高亮区域命中单条或多条重叠线程时触发。 */
  onSelectAnnotationThreads?: (
    hits: readonly AnnotationClickHit[],
    context: AnnotationSelectContext,
  ) => void;
  /** 文档树与批注集合重定位完成后回调（携带 resolvedState/ranges/文档序）。 */
  onAnnotationAnchorsResolved?: (
    resolved: readonly ResolvedAnnotationAnchor[],
  ) => void;
  /** 用户编辑正文将某条未解决划词批注的文字全部删除时触发。 */
  onAnnotationsTextDeleted?: (threadIds: readonly string[]) => void;
  /** 用户编辑正文将正在起草的划词批注文字全部删除时触发。 */
  onDraftAnnotationTextDeleted?: () => void;
  /** Block 级运行时权限配置（缺省全可写，支持受控热更新）。 */
  blockPermissions?: BlockPermissionConfig;
  /** 领域无关的通用结构约束回调。 */
  structureConstraint?: KdocStructureConstraint;
  /** 块头/块尾 DOM 定制插槽适配器（Light DOM / Shadow DOM 通用）。 */
  blockChrome?: BlockChromeAdapter;
  /** React 便捷块头插槽（通过 createPortal 挂载至 NodeView 容器）。 */
  renderBlockHeader?: (ctx: BlockChromeContext) => ReactNode;
  /** React 便捷块尾插槽（通过 createPortal 挂载至 NodeView 容器）。 */
  renderBlockFooter?: (ctx: BlockChromeContext) => ReactNode;
  /** 是否将已解析 documentInclude 内的标题汇入主文档目录与连续编号（默认 true）。 */
  includeEmbeddedHeadings?: boolean;
  /** 事务被权限总闸拦截时触发。 */
  onPermissionDenied?: (event: BlockPermissionDeniedEvent) => void;
  /** 事务产生新 blockId 时触发。 */
  onBlockCreated?: (events: BlockCreatedEvent[]) => void;
  /** 顶层 section 插入/更新/删除生命周期回调（按 section.id 追踪，适合同步业务数据库记录）。 */
  onSectionInserted?: (event: SectionLifecycleEvent) => void;
  onSectionUpdated?: (event: SectionLifecycleEvent) => void;
  onSectionDeleted?: (event: SectionLifecycleEvent) => void;
}

export interface KdocEditorHandle {
  insertImage(
    assetId: string,
    altText?: string,
    assetVersion?: number,
    sizeHint?: ImageAssetSizeHint,
  ): void;
  insertExternalImage(
    src: string,
    altText?: string,
    sizeHint?: ImageAssetSizeHint,
  ): void;
  insertAttachment(assetId: string): void;
  replaceAsset(
    blockId: string,
    assetId: string,
    altText?: string,
    assetVersion?: number,
    sizeHint?: ImageAssetSizeHint,
  ): void;
  insertSnippetRef(snippetId: string, revision: number): void;
  insertSnippetCopy(body: KDocDocument | unknown): SnippetCopyResult;
  detachSnippetRef(
    blockId: string,
    body: KDocDocument | unknown,
  ): SnippetCopyResult;
  insertDocumentRef(documentId: string, blockId: string): void;
  changeDocumentRef(
    referenceId: string,
    target?: { documentId: string; blockId: string },
  ): void;
  updateSnippetRevision(blockId: unknown, revision: number): void;
  scrollToBlock(blockId: string, options?: ScrollToBlockOptions): boolean;
  scrollToAnnotation(threadId: string): boolean;
  scrollToDraftAnnotation(): boolean;
  setLiveStream(live: { text: string; streaming: boolean } | null): void;
  replaceDocument(
    next: KDocDocument | unknown,
    options?: ReplaceDocumentOptions,
  ): boolean;
  replaceKdocDocument(
    kdocDoc: unknown,
    options?: ReplaceDocumentOptions,
  ): boolean;
  appendKdocDocument(kdocDoc: unknown): boolean;
  getJSON(): JSONContent | null;
  getKdoc(): KDocDocument;
  getHtml(): string;
  getHtmlAsync(): Promise<string>;
  getValue(): KdocEditorValue;
  setValue(input: KdocEditorInput, format?: KdocEditorValueFormat): boolean;
  setHtml(html: string): boolean;
  focus(): void;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  /** 显式清空 ProseMirror history 撤销/重做栈。 */
  clearHistory(): boolean;
  /** 命令式热更新 Block 级运行时权限（与可选结构约束）。 */
  setBlockPermissions(
    config: BlockPermissionConfig,
    structureConstraint?: KdocStructureConstraint,
  ): void;
}

interface UploadCard {
  id: string;
  name: string;
  status: "uploading" | "failed";
  error?: string;
}

const defaultEmptyHint = "从这里开始。输入内容，或输入 “/” 插入内容…";
const classicEmptyHint = "从这里开始输入正文内容…";

/** 测量编辑器正文区域（或容器正文）当前可用于放置新表格的内部宽度（px）。 */
const availableTableWidthOf = (
  editor:
    | {
        view?: {
          dom?: Element | null;
          domAtPos?: (pos: number) => { node: Node; offset: number };
        };
        state?: { doc?: { content?: { size?: number } } };
      }
    | null
    | undefined,
  anchorPos?: number | null,
): number | undefined => {
  const dom = editor?.view?.dom;
  if (!(dom instanceof HTMLElement) || dom.clientWidth <= 0) return undefined;
  let hostEl: HTMLElement = dom;
  if (
    typeof anchorPos === "number" &&
    editor?.view?.domAtPos &&
    typeof editor?.state?.doc?.content?.size === "number"
  ) {
    try {
      const clamped = Math.max(
        0,
        Math.min(anchorPos, editor.state.doc.content.size),
      );
      const resolved = editor.view.domAtPos(clamped).node;
      const el =
        resolved instanceof HTMLElement ? resolved : resolved.parentElement;
      const container = el?.closest<HTMLElement>(
        ".kdoc-details-body, .kdoc-tab-body, .kdoc-callout-body, .kdoc-step-body, .kdoc-blockquote, .kdoc-column",
      );
      if (container && container.clientWidth > 0) hostEl = container;
    } catch {
      // 忽略测试 DOM 或未挂载边界
    }
  }
  const cs =
    typeof getComputedStyle === "function" ? getComputedStyle(hostEl) : null;
  const padX = cs
    ? (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
    : 0;
  const inner = Math.floor(hostEl.clientWidth - padX);
  return inner > 0 ? inner : undefined;
};

const stageOf = (el: HTMLElement | null) =>
  el?.closest<HTMLElement>(".editor-page") ?? el;

const findScrollParent = findNearestScrollParent;

/**
 * KDoc 内容编辑器统一入口：管理共享 Tiptap 内核、句柄与业务弹层，并在
 * `BlockEditorShell`（现代块式模式）与 `ClassicEditorShell`（传统富文本模式）
 * 之间支持运行期无损切换。
 */
export const KdocEditor = forwardRef<KdocEditorHandle, KdocEditorProps>(
  function KdocEditor(
    {
      value,
      defaultValue,
      valueFormat,
      inputFormat,
      onChange,
      onValueChange,
      onKdocChange,
      onHtmlChange,
      onImportWarnings,
      onReady,
      editable = true,
      mode = "edit",
      theme,
      isolateTheme,
      variant = "block",
      preset = "classic-standard",
      stickyHeader = true,
      toolbarWidth,
      restriction,
      ariaLabel = "正文",
      locale,
      resourceAdapter,
      imageSourceMode,
      allowLoopbackHttp,
      allowedImageSchemes,
      ignoredShortcuts,
      onHostShortcut,
      imageDisplay: imageDisplayProp,
      attachmentDisplay: attachmentDisplayProp,
      attachmentActions,
      previewHost,
      insertKinds,
      snippetApproved,
      uploadImage,
      importExternalImage,
      onRequestAsset,
      onRequestDocumentRef,
      documentLinkProject,
      onRequestDocumentLink,
      onRequestSnippetRef,
      onDetachSnippetRef,
      onOpenSnippet,
      onCopyBlockLink,
      onDownloadAttachment,
      resetKey,
      chrome,
      className,
      emptyHint,
      highlightBlockId,
      highlightInlineTarget,
      aiAssistant,
      annotations,
      draftAnnotationAnchor,
      activeAnnotationThreadId,
      focusedResolvedAnnotationThreadId,
      onRequestCreateAnnotation,
      onSelectAnnotationThreads,
      onAnnotationAnchorsResolved,
      onAnnotationsTextDeleted,
      onDraftAnnotationTextDeleted,
      blockPermissions,
      structureConstraint,
      blockChrome,
      renderBlockHeader,
      renderBlockFooter,
      includeEmbeddedHeadings = true,
      onPermissionDenied,
      onBlockCreated,
      onSectionInserted,
      onSectionUpdated,
      onSectionDeleted,
    },
    ref,
  ) {
    const isClassic = variant === "classic";
    const chromeOptions = isClassic
      ? {
          blockRail: false,
          blockMenu: false,
          blockToolbar: true,
          tableGuide: true,
          slashMenu: false,
          selectionBubble: true,
          drag: false,
          uploadOverlay: true,
          imageLightbox: true,
          imageCrop: true,
          toc: false,
          ...chrome,
        }
      : {
          blockRail: true,
          blockMenu: true,
          blockToolbar: true,
          tableGuide: true,
          slashMenu: true,
          selectionBubble: true,
          drag: true,
          uploadOverlay: true,
          imageLightbox: true,
          imageCrop: true,
          toc: false,
          ...chrome,
        };
    const preview = mode === "preview";
    const disabled = preview || !editable;
    const hasRail = !disabled && chromeOptions.blockRail;
    const aiEnabled = Boolean(aiAssistant?.enabled && !disabled);
    const canAnnotate = Boolean(onRequestCreateAnnotation);
    const viewerClassicAnnotationBubble =
      isClassic && disabled && canAnnotate && !preview;
    const mountBlockShell =
      !isClassic ||
      chromeOptions.blockRail ||
      chromeOptions.blockMenu ||
      chromeOptions.blockToolbar ||
      chromeOptions.tableGuide ||
      chromeOptions.slashMenu ||
      chromeOptions.selectionBubble ||
      viewerClassicAnnotationBubble;
    const uiLabels = useMemo<KdocUiLabels>(
      () => (locale ? kdocUiLabels(locale) : KDOC_ZH_LABELS),
      [locale],
    );
    const uiLabelsRef = useRef<KdocUiLabels>(uiLabels);
    uiLabelsRef.current = uiLabels;

    const variantRef = useRef<KdocEditorVariant>(variant);
    variantRef.current = variant;

    const effectiveImageSourceMode: KdocImageSourceMode =
      imageSourceMode ??
      (imageDisplayProp || previewHost ? "asset-only" : "external-allowed");
    const effectiveImageSrcPolicy = useMemo<KdocImageSrcPolicy>(
      () =>
        resolveImageSrcPolicy(
          { allowLoopbackHttp, allowedImageSchemes },
          resourceAdapter,
        ),
      [allowLoopbackHttp, allowedImageSchemes, resourceAdapter],
    );
    const defaultStandaloneAdapterRef = useRef<KdocResourceAdapter | null>(
      null,
    );
    const defaultStandalonePolicyRef = useRef<string>("");
    const effectiveResourceAdapter = useMemo<
      KdocResourceAdapter | undefined
    >(() => {
      if (resourceAdapter) return resourceAdapter;
      if (!imageDisplayProp && !attachmentDisplayProp && !previewHost) {
        const policyKey = JSON.stringify({
          allowLoopbackHttp: effectiveImageSrcPolicy.allowLoopbackHttp ?? false,
          allowedImageSchemes:
            effectiveImageSrcPolicy.allowedImageSchemes ?? [],
        });
        if (
          !defaultStandaloneAdapterRef.current ||
          defaultStandalonePolicyRef.current !== policyKey
        ) {
          defaultStandalonePolicyRef.current = policyKey;
          const urlOnly = createExternalUrlResourceAdapter({
            allowHttp: true,
            allowRelative: true,
            allowDataUrl: true,
            ...effectiveImageSrcPolicy,
          });
          defaultStandaloneAdapterRef.current = {
            imageSourceMode: urlOnly.imageSourceMode,
            ...effectiveImageSrcPolicy,
            resolveImage: urlOnly.resolveImage,
            importExternalImage: urlOnly.importExternalImage,
          };
        }
        return defaultStandaloneAdapterRef.current;
      }
      return undefined;
    }, [
      attachmentDisplayProp,
      effectiveImageSrcPolicy,
      imageDisplayProp,
      previewHost,
      resourceAdapter,
    ]);
    const fallbackImageDisplayRef = useRef<ImageDisplayRef | null>(null);
    if (!fallbackImageDisplayRef.current) {
      fallbackImageDisplayRef.current = createImageDisplayRef(undefined, {
        resourceAdapter: effectiveResourceAdapter ?? null,
        imageSourceMode: effectiveImageSourceMode,
        ...effectiveImageSrcPolicy,
      });
    }
    const imageDisplay: ImageDisplayRef =
      imageDisplayProp ?? fallbackImageDisplayRef.current;
    imageDisplay.current.resourceAdapter =
      resourceAdapter ??
      imageDisplay.current.resourceAdapter ??
      effectiveResourceAdapter ??
      null;
    imageDisplay.current.imageSourceMode =
      imageSourceMode ??
      imageDisplay.current.imageSourceMode ??
      effectiveImageSourceMode;
    imageDisplay.current.allowLoopbackHttp =
      allowLoopbackHttp ??
      effectiveResourceAdapter?.allowLoopbackHttp ??
      (imageDisplayProp ? imageDisplay.current.allowLoopbackHttp : undefined);
    imageDisplay.current.allowedImageSchemes =
      allowedImageSchemes ??
      effectiveResourceAdapter?.allowedImageSchemes ??
      (imageDisplayProp ? imageDisplay.current.allowedImageSchemes : undefined);

    const fallbackAttachmentDisplayRef = useRef<AttachmentDisplayRef | null>(
      null,
    );
    if (!fallbackAttachmentDisplayRef.current) {
      fallbackAttachmentDisplayRef.current = createAttachmentDisplayRef(
        undefined,
        effectiveResourceAdapter ?? null,
      );
    }
    const attachmentDisplay: AttachmentDisplayRef =
      attachmentDisplayProp ?? fallbackAttachmentDisplayRef.current;
    attachmentDisplay.current.resourceAdapter =
      resourceAdapter ??
      attachmentDisplay.current.resourceAdapter ??
      effectiveResourceAdapter ??
      null;

    const effectiveUploadImage = useMemo(() => {
      if (uploadImage) return uploadImage;
      if (!effectiveResourceAdapter?.uploadImage) return undefined;
      const adapterUpload = effectiveResourceAdapter.uploadImage;
      return async (file: File) => {
        const res = await adapterUpload(file);
        return {
          assetId: res.assetId ?? "",
          assetVersion: 1,
          mediaType: res.mediaType,
          width: res.width,
          height: res.height,
          src: res.src,
        };
      };
    }, [effectiveResourceAdapter, uploadImage]);

    const effectiveImportExternalImage = useMemo(() => {
      if (importExternalImage) return importExternalImage;
      if (!effectiveResourceAdapter?.importExternalImage) return undefined;
      const adapterImport = effectiveResourceAdapter.importExternalImage;
      return async (input: { url: string; altText?: string }) => {
        const res = await adapterImport({
          url: input.url,
          ...(input.altText ? { altText: input.altText } : {}),
        });
        if (!res) {
          throw new Error("外部图片导入未返回资源信息");
        }
        return {
          assetId: res.assetId ?? "",
          assetVersion: 1,
          mediaType: res.mediaType,
          width: res.width,
          height: res.height,
          src: res.src,
        };
      };
    }, [effectiveResourceAdapter, importExternalImage]);

    const callbacksRef = useRef({
      onChange,
      onValueChange,
      onKdocChange,
      onHtmlChange,
      onImportWarnings,
      onReady,
      onRequestAsset,
      onRequestDocumentRef,
      onRequestSnippetRef,
      onDetachSnippetRef,
      onOpenSnippet,
      onCopyBlockLink,
      onDownloadAttachment,
      onRequestCreateAnnotation,
      onSelectAnnotationThreads,
      onAnnotationAnchorsResolved,
      onAnnotationsTextDeleted,
      onDraftAnnotationTextDeleted,
      onPermissionDenied,
      onBlockCreated,
      onSectionInserted,
      onSectionUpdated,
      onSectionDeleted,
    });
    callbacksRef.current = {
      onChange,
      onValueChange,
      onKdocChange,
      onHtmlChange,
      onImportWarnings,
      onReady,
      onRequestAsset,
      onRequestDocumentRef,
      onRequestSnippetRef,
      onDetachSnippetRef,
      onOpenSnippet,
      onCopyBlockLink,
      onDownloadAttachment,
      onRequestCreateAnnotation,
      onSelectAnnotationThreads,
      onAnnotationAnchorsResolved,
      onAnnotationsTextDeleted,
      onDraftAnnotationTextDeleted,
      onPermissionDenied,
      onBlockCreated,
      onSectionInserted,
      onSectionUpdated,
      onSectionDeleted,
    };
    const blockChromeRef = useRef(blockChrome);
    blockChromeRef.current = blockChrome;
    const renderBlockHeaderRef = useRef(renderBlockHeader);
    renderBlockHeaderRef.current = renderBlockHeader;
    const renderBlockFooterRef = useRef(renderBlockFooter);
    renderBlockFooterRef.current = renderBlockFooter;
    const includeEmbeddedHeadingsRef = useRef(
      includeEmbeddedHeadings !== false,
    );
    includeEmbeddedHeadingsRef.current = includeEmbeddedHeadings !== false;

    interface ChromePortalEntry {
      key: string;
      slot: "header" | "footer";
      container: HTMLElement;
      ctx: BlockChromeContext;
    }
    const isRenderingRef = useRef(true);
    isRenderingRef.current = true;
    const mountedRef = useRef(false);
    const portalSeqRef = useRef(0);
    const portalFlushScheduledRef = useRef(false);
    const portalEntriesMapRef = useRef(new Map<string, ChromePortalEntry>());
    const portalElToKeyRef = useRef(new WeakMap<HTMLElement, string>());
    const [portalEntries, setPortalEntries] = useState<ChromePortalEntry[]>([]);
    const flushChromePortals = useCallback(() => {
      if (!mountedRef.current) return;
      if (isRenderingRef.current) {
        if (portalFlushScheduledRef.current) return;
        portalFlushScheduledRef.current = true;
        queueMicrotask(() => {
          portalFlushScheduledRef.current = false;
          if (!mountedRef.current) return;
          setPortalEntries(Array.from(portalEntriesMapRef.current.values()));
        });
        return;
      }
      setPortalEntries(Array.from(portalEntriesMapRef.current.values()));
    }, []);
    useEffect(() => {
      isRenderingRef.current = false;
      mountedRef.current = true;
      setPortalEntries(Array.from(portalEntriesMapRef.current.values()));
      return () => {
        mountedRef.current = false;
      };
    }, []);
    useEffect(() => {
      isRenderingRef.current = false;
    });
    const chromeAdapterProxy = useMemo<BlockChromeAdapter>(
      () => ({
        renderHeader(ctx) {
          if (renderBlockHeaderRef.current) {
            const container = ctx.dom.ownerDocument.createElement("div");
            container.className = "kdoc-block-chrome-portal";
            container.setAttribute("data-chrome-slot", "header");
            const key = `hdr-${++portalSeqRef.current}`;
            portalElToKeyRef.current.set(container, key);
            portalEntriesMapRef.current.set(key, {
              key,
              slot: "header",
              container,
              ctx,
            });
            flushChromePortals();
            return container;
          }
          return blockChromeRef.current?.renderHeader?.(ctx);
        },
        updateHeader(el, ctx) {
          const key = portalElToKeyRef.current.get(el);
          if (key) {
            const existing = portalEntriesMapRef.current.get(key);
            if (existing) {
              portalEntriesMapRef.current.set(key, { ...existing, ctx });
              flushChromePortals();
            }
            return;
          }
          blockChromeRef.current?.updateHeader?.(el, ctx);
        },
        destroyHeader(el, ctx) {
          const key = portalElToKeyRef.current.get(el);
          if (key) {
            portalElToKeyRef.current.delete(el);
            portalEntriesMapRef.current.delete(key);
            flushChromePortals();
            return;
          }
          blockChromeRef.current?.destroyHeader?.(el, ctx);
        },
        renderFooter(ctx) {
          if (renderBlockFooterRef.current) {
            const container = ctx.dom.ownerDocument.createElement("div");
            container.className = "kdoc-block-chrome-portal";
            container.setAttribute("data-chrome-slot", "footer");
            const key = `ftr-${++portalSeqRef.current}`;
            portalElToKeyRef.current.set(container, key);
            portalEntriesMapRef.current.set(key, {
              key,
              slot: "footer",
              container,
              ctx,
            });
            flushChromePortals();
            return container;
          }
          return blockChromeRef.current?.renderFooter?.(ctx);
        },
        updateFooter(el, ctx) {
          const key = portalElToKeyRef.current.get(el);
          if (key) {
            const existing = portalEntriesMapRef.current.get(key);
            if (existing) {
              portalEntriesMapRef.current.set(key, { ...existing, ctx });
              flushChromePortals();
            }
            return;
          }
          blockChromeRef.current?.updateFooter?.(el, ctx);
        },
        destroyFooter(el, ctx) {
          const key = portalElToKeyRef.current.get(el);
          if (key) {
            portalElToKeyRef.current.delete(el);
            portalEntriesMapRef.current.delete(key);
            flushChromePortals();
            return;
          }
          blockChromeRef.current?.destroyFooter?.(el, ctx);
        },
        getBlockAttributes(ctx) {
          return blockChromeRef.current?.getBlockAttributes?.(ctx);
        },
      }),
      [flushChromePortals],
    );
    const previewHostPropRef = useRef(previewHost);
    previewHostPropRef.current = previewHost;
    const detachSnippetRefFnRef = useRef<
      (blockId: string, body: unknown) => SnippetCopyResult
    >(() => ({
      inserted: false,
      degradedKinds: [],
      error: "编辑器未就绪",
    }));
    const effectivePreviewHostRef = useMemo<KdocPreviewHostRef>(
      () => ({
        get current() {
          const base = previewHostPropRef.current?.current ?? null;
          if (!base) return null;
          const hostDetach =
            base.onDetachSnippetRef ?? callbacksRef.current.onDetachSnippetRef;
          const hostOpen =
            base.onOpenSnippet ?? callbacksRef.current.onOpenSnippet;
          return {
            ...base,
            onDetachSnippetRef:
              hostDetach ??
              ((blockId, _snippetId, _revision, body) => {
                const res = detachSnippetRefFnRef.current(blockId, body);
                if (res.inserted) {
                  setNotice("已将关联引用转为可编辑内容，可按 Cmd/Ctrl+Z 撤销");
                } else if (res.error) {
                  setNotice(res.error);
                }
              }),
            ...(hostOpen ? { onOpenSnippet: hostOpen } : {}),
          };
        },
      }),
      [],
    );
    const uploadRef = useRef(effectiveUploadImage);
    uploadRef.current = effectiveUploadImage;
    const importExternalImageRef = useRef(effectiveImportExternalImage);
    importExternalImageRef.current = effectiveImportExternalImage;
    const imageSourceModeRef = useRef(effectiveImageSourceMode);
    imageSourceModeRef.current = effectiveImageSourceMode;
    const resourceAdapterRef = useRef(effectiveResourceAdapter);
    resourceAdapterRef.current = effectiveResourceAdapter;
    const imageSrcPolicyRef = useRef<KdocImageSrcPolicy>(
      effectiveImageSrcPolicy,
    );
    imageSrcPolicyRef.current = effectiveImageSrcPolicy;
    const ignoredShortcutsRef = useRef<readonly string[] | undefined>(
      ignoredShortcuts,
    );
    ignoredShortcutsRef.current = ignoredShortcuts;
    const onHostShortcutRef = useRef<KdocHostShortcutHandler | undefined>(
      onHostShortcut,
    );
    onHostShortcutRef.current = onHostShortcut;
    const localeRef = useRef(locale);
    localeRef.current = locale;

    const [uploads, setUploads] = useState<UploadCard[]>([]);
    const uploadInputRef = useRef<HTMLInputElement>(null);
    const scrollHighlightTimerRef = useRef<number>(0);
    const annotationPulseTimerRef = useRef<number>(0);
    const noticeTimerRef = useRef<number>(0);
    const lastResolvedSignatureRef = useRef<string>("");
    const lastActiveThreadIdRef = useRef<string | null>(null);
    const requestBlockAnnotationRef = useRef<(blockId: string) => void>(
      () => {},
    );
    const copyBlockLinkRef = useRef<(blockId: string) => void>(() => {});
    const previewDrawingRef = useRef<
      (target: {
        blockId: string;
        drawingId: string;
        version: number;
        title?: string;
        src?: string;
      }) => void
    >(() => {});
    const [lightbox, setLightbox] = useState<ImageLightboxTarget | null>(null);
    const [cropTarget, setCropTarget] = useState<ImageCropTarget | null>(null);
    const [notice, setNotice] = useState("");
    const [externalImageDialogOpen, setExternalImageDialogOpen] =
      useState(false);
    const [externalImageError, setExternalImageError] = useState("");
    const [linkOpen, setLinkOpen] = useState(false);
    const [linkError, setLinkError] = useState("");
    const [contextualKey, setContextualKey] = useState("");
    void contextualKey;
    const [toolbarVersion, setToolbarVersion] = useState(0);
    const [colorPickerOpen, setColorPickerOpen] = useState(false);
    const [fontSizeMenuOpen, setFontSizeMenuOpen] = useState(false);
    const fontSizeMenuRef = useRef<HTMLDivElement | null>(null);
    const [blockLinkCopied, setBlockLinkCopied] = useState(false);
    const [linkPreview, setLinkPreview] = useState<{
      trigger: HTMLElement;
      documentId: string;
      blockId?: string;
      occurrenceId: string | null;
    } | null>(null);
    const [aiSession, setAiSession] = useState<{
      anchor: CapturedAiAnchor;
      styleAnchor: { top: number; left: number; stageWidth?: number };
      initialAction?: KdocAiAction;
    } | null>(null);
    const cropTargetRef = useRef(cropTarget);
    cropTargetRef.current = cropTarget;
    const linkPreviewRef = useRef(linkPreview);
    linkPreviewRef.current = linkPreview;
    const aiSessionRef = useRef(aiSession);
    aiSessionRef.current = aiSession;
    const prevPermSnapRef = useRef<{
      docDefaultEdit: boolean;
      permissions: Record<string, { edit: boolean }>;
    } | null>(null);
    const hadAiSessionRef = useRef(false);
    const externalLiveStreamRef = useRef<{
      text: string;
      streaming: boolean;
    } | null>(null);
    // P8-T019: coalesce AI token updates to one decoration dispatch per frame.
    const aiLiveStreamRafRef = useRef(0);
    const aiLiveStreamPendingRef = useRef<{
      text: string;
      streaming: boolean;
    } | null>(null);
    const aiRestoreFocusRef = useRef<HTMLElement | null>(null);

    const suppressUpdateEmitRef = useRef(false);
    const pendingDeletedAnnotationThreadIdsRef = useRef<Set<string>>(new Set());
    const pendingDeletedDraftRef = useRef(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
    const setRootNode = useCallback((node: HTMLDivElement | null) => {
      rootRef.current = node;
      setStageEl(node);
    }, []);
    const portalContainer = useMemo(
      () => resolvePortalContainer(stageEl),
      [stageEl],
    );
    const pendingInsertAnchor = useRef<number | null>(null);
    const pendingInsertPlacement = useRef<BlockInsertPlacement | boolean>(
      false,
    );
    const startImageUploadsRef = useRef<(files: File[]) => void>(() => {});
    const startExternalImageImportsRef = useRef<
      (items: PastedExternalImage[]) => void
    >(() => {});
    const blockShellKeyHandlerRef = useRef<
      (view: EditorView, event: KeyboardEvent) => boolean
    >(() => false);
    const blockShellCloseOverlaysRef = useRef<(() => void) | null>(null);
    const blockShellOpenTablePickerRef = useRef<
      | ((
          anchor?: number | null,
          placement?: boolean | BlockInsertPlacement,
        ) => boolean)
      | null
    >(null);
    const blockShellOpenColumnsPickerRef = useRef<
      | ((
          anchor?: number | null,
          placement?: boolean | BlockInsertPlacement,
        ) => boolean)
      | null
    >(null);
    const inlineMathPopoverCloseRef = useRef<(() => void) | null>(null);
    const openInlineMathAtSelectionRef = useRef<() => void>(() => {});
    const openLinkDialogRef = useRef<() => void>(() => {});

    const menuItems = useMemo(() => {
      const hasDrawing = Boolean(
        effectivePreviewHostRef.current?.drawings?.openDrawingEditor,
      );
      const canInsertExternalImage =
        effectiveImageSourceMode === "external-allowed";
      return (insertKinds ?? coreInsertKinds).filter(([kind]) => {
        if (kind === "image-upload") {
          return Boolean(effectiveUploadImage) && !onRequestAsset;
        }
        if (kind === "image") {
          return Boolean(onRequestAsset) || canInsertExternalImage;
        }
        if (kind === "attachment") return Boolean(onRequestAsset);
        if (kind === "documentRef") return Boolean(onRequestDocumentRef);
        if (kind === "snippetRef") return Boolean(onRequestSnippetRef);
        if (kind === "drawingBlock") return hasDrawing;
        return true;
      });
    }, [
      effectiveImageSourceMode,
      effectivePreviewHostRef,
      effectiveUploadImage,
      insertKinds,
      onRequestAsset,
      onRequestDocumentRef,
      onRequestSnippetRef,
    ]);

    const resolvedInputFormat = valueFormat ?? inputFormat;
    const rawInitialInput = value ?? defaultValue;
    const normalizedInitial = useMemo(() => {
      const normalized = normalizeEditorInputToTiptap(rawInitialInput, {
        format: resolvedInputFormat,
        imageSourceMode: effectiveImageSourceMode,
        resourceAdapter: effectiveResourceAdapter,
        ...effectiveImageSrcPolicy,
      });
      return {
        content: contentForEditor(normalized.tiptap),
        warnings: normalized.warnings,
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [resetKey]);
    const initialContent = normalizedInitial.content;
    const lastEmittedWarningsRef = useRef<readonly KdocHtmlImportWarning[]>([]);
    useEffect(() => {
      if (
        normalizedInitial.warnings.length > 0 &&
        normalizedInitial.warnings !== lastEmittedWarningsRef.current
      ) {
        lastEmittedWarningsRef.current = normalizedInitial.warnings;
        callbacksRef.current.onImportWarnings?.(normalizedInitial.warnings);
      }
    }, [normalizedInitial]);
    const [tocItems, setTocItems] = useState<DocumentTocItem[]>(() =>
      chromeOptions.toc ? extractDocumentTocFromJson(initialContent) : [],
    );
    const tocEnabledRef = useRef(chromeOptions.toc);
    tocEnabledRef.current = chromeOptions.toc;
    const syncToc = useCallback((e: Editor) => {
      if (!tocEnabledRef.current) return;
      const next = extractDocumentToc(e.state.doc, {
        includeEmbeddedHeadings: includeEmbeddedHeadingsRef.current,
        resolvedIncludes: getDocumentIncludeResolvedMap(e.state),
      });
      setTocItems((prev) => (tocItemsEqual(prev, next) ? prev : next));
    }, []);

    const syncContextual = useCallback((e: Editor) => {
      const next = contextualStateKey(e);
      setContextualKey((prev) => (prev === next ? prev : next));
    }, []);

    const editor = useKdocEditor({
      content: initialContent,
      editable: editable && !preview,
      extensionOptions: {
        locale,
        uiLabelsRef,
        imageDisplay,
        attachmentDisplay,
        attachmentActions,
        previewHost: effectivePreviewHostRef,
        restriction,
        imageSourceMode: effectiveImageSourceMode,
        resourceAdapter: effectiveResourceAdapter ?? null,
        ...effectiveImageSrcPolicy,
        imageSrcPolicyRef,
        ignoredShortcuts,
        ignoredShortcutsRef,
        onHostShortcut,
        onHostShortcutRef,
        blockPermissions,
        structureConstraint,
        blockChrome: chromeAdapterProxy,
        includeEmbeddedHeadingsRef,
        onPermissionDenied: (event) =>
          callbacksRef.current.onPermissionDenied?.(event),
        onBlockCreated: (events) =>
          callbacksRef.current.onBlockCreated?.(events),
        onSectionInserted: (event) =>
          callbacksRef.current.onSectionInserted?.(event),
        onSectionUpdated: (event) =>
          callbacksRef.current.onSectionUpdated?.(event),
        onSectionDeleted: (event) =>
          callbacksRef.current.onSectionDeleted?.(event),
        hostHooks: {
          onImageFiles: (files: File[]) => startImageUploadsRef.current(files),
          onExternalImages:
            effectiveUploadImage ||
            effectiveImportExternalImage ||
            effectiveImageSourceMode === "external-allowed"
              ? (items: PastedExternalImage[]) =>
                  startExternalImageImportsRef.current(items)
              : undefined,
          ensureTrailingBlock: editable && !preview,
          documentLinkProject,
          onRequestBlockAnnotation: (blockId: string) =>
            requestBlockAnnotationRef.current(blockId),
          onCopyBlockLink: (blockId: string) =>
            copyBlockLinkRef.current(blockId),
          onPreviewDrawing: (target) => previewDrawingRef.current(target),
          onSelectAnnotationThreads: (hits, context) =>
            callbacksRef.current.onSelectAnnotationThreads?.(hits, context),
        },
      },
      ariaLabel,
      role: "textbox",
      editorProps: {
        handleKeyDown: (view, event) => {
          const ignored = matchIgnoredShortcut(
            event,
            ignoredShortcutsRef.current,
          );
          if (ignored) {
            dispatchHostShortcutOnce(ignored, event, onHostShortcutRef.current);
            return false;
          }
          if (blockShellKeyHandlerRef.current(view, event)) return true;
          if (
            (event.metaKey || event.ctrlKey) &&
            event.shiftKey &&
            !event.altKey &&
            event.key.toLowerCase() === "e"
          ) {
            event.preventDefault();
            openInlineMathAtSelectionRef.current();
            return true;
          }
          if (
            (event.metaKey || event.ctrlKey) &&
            !event.shiftKey &&
            !event.altKey &&
            event.key.toLowerCase() === "k" &&
            view.editable
          ) {
            const docLinkMark = view.state.schema.marks.documentLink;
            const { from, to } = view.state.selection;
            const hasDocLink =
              Boolean(docLinkMark) &&
              from !== to &&
              view.state.doc.rangeHasMark(from, to, docLinkMark);
            if (!hasDocLink && view.state.schema.marks.link) {
              event.preventDefault();
              openLinkDialogRef.current();
              return true;
            }
          }
          return false;
        },
      },
      callbacks: {
        onCreate: ({ editor: e }) => {
          syncContextual(e);
          syncToc(e);
          if (externalLiveStreamRef.current) {
            setDocumentLiveStream(e, externalLiveStreamRef.current);
          }
          callbacksRef.current.onReady?.();
        },
        onUpdate: ({ editor: e, transaction }) => {
          if (!transaction.docChanged) return;
          syncToc(e);
          syncContextual(e);
          const hlState = getAnnotationHighlightState(e.state);
          if (hlState?.resolved) notifyResolvedIfChanged(hlState.resolved);
          if (!e.isEditable || suppressUpdateEmitRef.current) return;
          if (transaction.getMeta("addToHistory") !== false) {
            if (hlState?.deletedTextThreadIds.length) {
              if (e.view?.composing) {
                for (const id of hlState.deletedTextThreadIds) {
                  pendingDeletedAnnotationThreadIdsRef.current.add(id);
                }
              } else {
                callbacksRef.current.onAnnotationsTextDeleted?.(
                  hlState.deletedTextThreadIds,
                );
              }
            }
            if (hlState?.draftTextDeleted) {
              if (e.view?.composing) {
                pendingDeletedDraftRef.current = true;
              } else {
                callbacksRef.current.onDraftAnnotationTextDeleted?.();
              }
            }
          }
          const nextJson = editorJSON(e);
          callbacksRef.current.onChange?.(nextJson);
          const {
            onValueChange: cbValue,
            onKdocChange: cbKdoc,
            onHtmlChange: cbHtml,
          } = callbacksRef.current;
          if (cbValue || cbKdoc || cbHtml) {
            const mode = imageSourceModeRef.current;
            // `nextJson` already passed editorJSON's single normalization pass.
            const kdoc = tiptapJsonToKdocDocument(nextJson, {
              imageSourceMode: mode,
              normalized: true,
            });
            cbKdoc?.(kdoc);
            if (cbValue || cbHtml) {
              const html = kdocDocumentToHtml(kdoc, {
                resourceAdapter: resourceAdapterRef.current,
                imageSourceMode: mode,
                ...imageSrcPolicyRef.current,
                locale: localeRef.current,
              });
              cbHtml?.(html);
              cbValue?.({ kdoc, tiptap: nextJson, html });
            }
          }
        },
        onSelectionUpdate: ({ editor: e }) => {
          syncContextual(e);
        },
        onTransaction: ({ editor: e, transaction }) => {
          if (transaction.getMeta(DOCUMENT_INCLUDE_UPDATE_META)) {
            syncToc(e);
          }
          if (
            variantRef.current === "classic" &&
            (transaction.docChanged ||
              transaction.selectionSet ||
              transaction.storedMarksSet)
          ) {
            setToolbarVersion((v) => v + 1);
          }
        },
      },
      deps: [resetKey],
    });

    const notifyResolvedIfChanged = useCallback(
      (resolved: readonly ResolvedAnnotationAnchor[]) => {
        const sig = resolvedAnnotationSignature(resolved);
        if (sig === lastResolvedSignatureRef.current) return;
        lastResolvedSignatureRef.current = sig;
        callbacksRef.current.onAnnotationAnchorsResolved?.(resolved);
      },
      [],
    );

    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      editor.setEditable(editable && !preview);
      editor.view.dispatch(
        editor.view.state.tr
          .setMeta(tableScrollTabIndexKey, preview || !editable)
          .setMeta("addToHistory", false),
      );
      if (isClassic) setToolbarVersion((v) => v + 1);
    }, [editor, editable, preview, isClassic]);

    useEffect(() => {
      uiLabelsRef.current = uiLabels;
      if (!editor || editor.isDestroyed) return;
      syncCalloutTitlesInRoot(editor.view.dom, uiLabels);
    }, [editor, uiLabels]);

    useEffect(() => {
      if (!disabled) return;
      inlineMathPopoverCloseRef.current?.();
      closeActiveNumberingPopover(false);
      setColorPickerOpen(false);
      setFontSizeMenuOpen(false);
      setLinkOpen(false);
      setLinkPreview(null);
      setCropTarget(null);
      setAiSession(null);
      blockShellCloseOverlaysRef.current?.();
    }, [disabled]);

    const permMountSkipRef = useRef(true);
    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      if (permMountSkipRef.current) {
        permMountSkipRef.current = false;
        return;
      }
      setBlockPermissions(
        editor.view,
        blockPermissions ?? {},
        structureConstraint,
      );
    }, [editor, blockPermissions, structureConstraint]);

    const includeHeadingsSkipRef = useRef(true);
    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      if (includeHeadingsSkipRef.current) {
        includeHeadingsSkipRef.current = false;
        return;
      }
      includeEmbeddedHeadingsRef.current = includeEmbeddedHeadings !== false;
      editor.view.dispatch(
        editor.view.state.tr
          .setMeta(HEADING_NUMBERING_REFRESH_META, true)
          .setMeta("addToHistory", false),
      );
      syncToc(editor);
    }, [editor, includeEmbeddedHeadings, syncToc]);

    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      const findPosByBlockId = (blockId: string): number | null => {
        if (!blockId) return null;
        let hit: number | null = null;
        editor.state.doc.descendants((node, pos) => {
          if (hit !== null) return false;
          if (node.isBlock && node.attrs?.id === blockId) {
            hit = pos;
            return false;
          }
          return true;
        });
        return hit;
      };
      const snapshotPermissions = () => {
        const ps = blockPermissionPluginKey.getState(editor.state);
        if (!ps) return null;
        const permissions: Record<string, { edit: boolean }> = {};
        for (const [id, bits] of Object.entries(ps.permissions)) {
          permissions[id] = { edit: bits.edit };
        }
        return {
          docDefaultEdit: ps.docDefault.edit,
          permissions,
        };
      };
      prevPermSnapRef.current = snapshotPermissions();
      return subscribeBlockPermissionSync(editor.view, () => {
        if (editor.isDestroyed) return;
        const prevSnap = prevPermSnapRef.current;
        const nextSnap = snapshotPermissions();
        let anyEditTightened = false;
        if (prevSnap && nextSnap) {
          if (prevSnap.docDefaultEdit && !nextSnap.docDefaultEdit) {
            anyEditTightened = true;
          } else {
            for (const [id, bits] of Object.entries(nextSnap.permissions)) {
              if (prevSnap.permissions[id]?.edit && !bits.edit) {
                anyEditTightened = true;
                break;
              }
            }
          }
        }
        prevPermSnapRef.current = nextSnap;

        const canEditCurrent = canEditBlockAt(
          editor.state,
          editor.state.selection.from,
        );
        if (!canEditCurrent) {
          // 权限热收紧：自动收口所有落在该块上的写浮层并保留光标只读浏览
          inlineMathPopoverCloseRef.current?.();
          closeActiveNumberingPopover(false);
          setColorPickerOpen(false);
          setFontSizeMenuOpen(false);
          setLinkOpen(false);
          setLinkPreview(null);
          setCropTarget(null);
          setAiSession(null);
          blockShellCloseOverlaysRef.current?.();
        } else {
          // 光标仍停留在未受影响的块上时，精确关闭所属块已转为只读的浮层
          const activeCrop = cropTargetRef.current;
          if (activeCrop) {
            const cropPos = findPosByBlockId(activeCrop.blockId);
            if (cropPos === null || !canEditBlockAt(editor.state, cropPos)) {
              setCropTarget(null);
            }
          }

          const activeAi = aiSessionRef.current;
          if (activeAi) {
            const { anchor } = activeAi;
            let aiEditable = true;
            if (anchor.sourceBlockId) {
              const aiPos = findPosByBlockId(anchor.sourceBlockId);
              if (aiPos === null || !canEditBlockAt(editor.state, aiPos)) {
                aiEditable = false;
              }
            } else {
              const clampedPos = Math.max(
                0,
                Math.min(anchor.blockPos, editor.state.doc.content.size),
              );
              aiEditable = canEditBlockAt(editor.state, clampedPos);
            }
            if (aiEditable && anchor.mode === "selection") {
              const from = Math.max(
                0,
                Math.min(anchor.from, editor.state.doc.content.size),
              );
              const to = Math.max(
                from,
                Math.min(anchor.to, editor.state.doc.content.size),
              );
              editor.state.doc.nodesBetween(from, to, (node, pos) => {
                if (!aiEditable) return false;
                if (node.isTextblock && !canEditBlockAt(editor.state, pos)) {
                  aiEditable = false;
                  return false;
                }
                return true;
              });
            }
            if (!aiEditable) {
              setAiSession(null);
            }
          }

          const activeLinkPreview = linkPreviewRef.current;
          if (activeLinkPreview) {
            const hostBlockId = activeLinkPreview.trigger
              .closest?.("[data-block-id]")
              ?.getAttribute("data-block-id");
            if (hostBlockId) {
              const linkPos = findPosByBlockId(hostBlockId);
              if (linkPos === null || !canEditBlockAt(editor.state, linkPos)) {
                setLinkPreview(null);
              }
            } else if (anyEditTightened) {
              setLinkPreview(null);
            }
          }

          // 对无精确目标块 ID 的全局写浮层，在文档存在任一权限由可写收紧为只读时安全收口
          if (anyEditTightened) {
            inlineMathPopoverCloseRef.current?.();
            closeActiveNumberingPopover(false);
          }
        }
        setToolbarVersion((v) => v + 1);
      });
    }, [editor]);

    // 字号下拉点击面板/触发器之外时收起（与 TablePopToolbar 下拉同规则）。
    useEffect(() => {
      if (!fontSizeMenuOpen) return;
      const handleMouseDown = (event: MouseEvent) => {
        if (
          fontSizeMenuRef.current &&
          !fontSizeMenuRef.current.contains(event.target as Node)
        ) {
          setFontSizeMenuOpen(false);
        }
      };
      document.addEventListener("mousedown", handleMouseDown);
      return () => document.removeEventListener("mousedown", handleMouseDown);
    }, [fontSizeMenuOpen]);

    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      const resolved = setAnnotationHighlightState(editor, {
        threads: annotations ?? [],
        activeThreadId: activeAnnotationThreadId ?? null,
        focusedResolvedThreadId: focusedResolvedAnnotationThreadId ?? null,
        draftAnchor: draftAnnotationAnchor ?? null,
      });
      notifyResolvedIfChanged(resolved);

      const nextActive = activeAnnotationThreadId ?? null;
      if (nextActive && nextActive !== lastActiveThreadIdRef.current) {
        lastActiveThreadIdRef.current = nextActive;
        const raf = requestAnimationFrame(() => {
          if (!editor.isDestroyed) {
            scrollToAnnotationInEditor(editor, nextActive, {
              pulse: true,
              pulseTimerRef: annotationPulseTimerRef,
            });
          }
        });
        return () => cancelAnimationFrame(raf);
      }
      if (!nextActive) {
        lastActiveThreadIdRef.current = null;
      }
      return undefined;
    }, [
      editor,
      annotations,
      draftAnnotationAnchor,
      activeAnnotationThreadId,
      focusedResolvedAnnotationThreadId,
      notifyResolvedIfChanged,
    ]);

    useEffect(() => {
      if (!editor || editor.isDestroyed || !editor.view?.dom) return;
      const dom = editor.view.dom;
      const handleCompositionEnd = () => {
        window.setTimeout(() => {
          if (editor.isDestroyed || !editor.view || editor.view.composing) {
            return;
          }
          const hlState = getAnnotationHighlightState(editor.state);
          if (
            pendingDeletedAnnotationThreadIdsRef.current.size > 0 &&
            hlState
          ) {
            const stillDeleted = Array.from(
              pendingDeletedAnnotationThreadIdsRef.current,
            ).filter((id) => {
              const found = hlState.resolved.find((r) => r.threadId === id);
              return (
                found &&
                found.status === "open" &&
                found.resolvedState === "detached"
              );
            });
            pendingDeletedAnnotationThreadIdsRef.current.clear();
            if (stillDeleted.length > 0) {
              callbacksRef.current.onAnnotationsTextDeleted?.(stillDeleted);
            }
          } else {
            pendingDeletedAnnotationThreadIdsRef.current.clear();
          }
          if (pendingDeletedDraftRef.current && hlState) {
            pendingDeletedDraftRef.current = false;
            if (hlState.draftAnchor && hlState.draftRanges.length === 0) {
              callbacksRef.current.onDraftAnnotationTextDeleted?.();
            }
          } else {
            pendingDeletedDraftRef.current = false;
          }
        }, 0);
      };
      dom.addEventListener("compositionend", handleCompositionEnd);
      return () => {
        dom.removeEventListener("compositionend", handleCompositionEnd);
      };
    }, [editor]);

    useEffect(
      () => () => {
        if (annotationPulseTimerRef.current) {
          window.clearTimeout(annotationPulseTimerRef.current);
          annotationPulseTimerRef.current = 0;
        }
        if (noticeTimerRef.current) {
          window.clearTimeout(noticeTimerRef.current);
          noticeTimerRef.current = 0;
        }
      },
      [],
    );

    useEffect(() => () => inlineMathPopoverCloseRef.current?.(), []);

    useEffect(() => {
      if (!aiEnabled) setAiSession(null);
    }, [aiEnabled]);

    useEffect(() => {
      if (!editor) return;
      if (!chromeOptions.toc) {
        setTocItems((prev) => (prev.length === 0 ? prev : []));
        return;
      }
      syncToc(editor);
    }, [editor, chromeOptions.toc, syncToc]);

    useEffect(() => {
      if (!editor || !highlightBlockId) return;
      const blockId = highlightBlockId;
      const selector = `[data-block-id="${CSS.escape(blockId)}"]`;
      const clear = () => {
        if (editor.isDestroyed) return;
        editor.view.dispatch(
          editor.view.state.tr.setMeta(blockHighlightKey, {
            blockId: null,
            inline: null,
          }),
        );
      };
      editor.view.dispatch(
        editor.view.state.tr.setMeta(blockHighlightKey, {
          blockId,
          inline: highlightInlineTarget ?? null,
        }),
      );
      let raf = 0;
      let tries = 0;
      const scroll = () => {
        const el = editor.view.dom.querySelector<HTMLElement>(selector);
        if (el && el.isConnected) {
          el.scrollIntoView({ block: "center" });
          return;
        }
        if (tries++ < 180) raf = requestAnimationFrame(scroll);
      };
      scroll();
      const timer = window.setTimeout(clear, 2600);
      return () => {
        cancelAnimationFrame(raf);
        window.clearTimeout(timer);
        clear();
      };
    }, [editor, highlightBlockId, highlightInlineTarget]);

    useEffect(() => {
      return () => {
        if (scrollHighlightTimerRef.current) {
          window.clearTimeout(scrollHighlightTimerRef.current);
          scrollHighlightTimerRef.current = 0;
        }
      };
    }, []);

    useEffect(() => {
      if (!blockLinkCopied) return;
      const timer = window.setTimeout(() => setBlockLinkCopied(false), 2600);
      return () => window.clearTimeout(timer);
    }, [blockLinkCopied]);

    useEffect(() => {
      setLinkPreview(null);
    }, [editor, preview]);

    const jumpToBlock = (blockId: string) => {
      if (!editor || editor.isDestroyed || !blockId) return;
      const element = editor.view.dom.querySelector<HTMLElement>(
        `[data-block-id="${CSS.escape(blockId)}"]`,
      );
      if (!element) return;
      revealTabSection(element);
      if (scrollHighlightTimerRef.current) {
        window.clearTimeout(scrollHighlightTimerRef.current);
        scrollHighlightTimerRef.current = 0;
      }
      editor.view.dispatch(
        editor.view.state.tr.setMeta(blockHighlightKey, {
          blockId,
          inline: null,
        }),
      );
      element.scrollIntoView({ block: "center" });
      scrollHighlightTimerRef.current = window.setTimeout(() => {
        if (editor.isDestroyed) return;
        editor.view.dispatch(
          editor.view.state.tr.setMeta(blockHighlightKey, {
            blockId: null,
            inline: null,
          }),
        );
        scrollHighlightTimerRef.current = 0;
      }, 2600);
    };

    const previewNavigate = (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!editor || editor.isDestroyed) return;
      const target = event.target as HTMLElement | null;
      if (
        !target ||
        target.closest(".kdoc-ref-wrapper") ||
        target.closest(".kdoc-link-popover")
      )
        return;
      const documentLink = target.closest<HTMLElement>(
        "[data-kdoc-document-id]",
      );
      if (documentLink) {
        const documentId = documentLink.dataset.kdocDocumentId ?? "";
        if (!documentId) return;
        const blockId = documentLink.dataset.kdocDocumentBlock || undefined;
        if (preview) {
          event.preventDefault();
          event.stopPropagation();
          void effectivePreviewHostRef.current?.documentReferences?.open(
            documentId,
            blockId,
          );
          return;
        }
        if (!effectivePreviewHostRef.current?.documentReferences) return;
        event.stopPropagation();
        let occurrenceId: string | null = null;
        try {
          const pos = editor.view.posAtDOM(documentLink, 0);
          const $pos = editor.state.doc.resolve(pos);
          const linkMarkOf = (node: typeof $pos.nodeAfter) =>
            node?.marks.find((mark) => mark.type.name === "documentLink");
          const mark =
            linkMarkOf($pos.nodeAfter) ??
            linkMarkOf($pos.nodeBefore) ??
            $pos.marks().find((mark) => mark.type.name === "documentLink");
          occurrenceId = mark?.attrs.occurrenceId ?? null;
        } catch {
          occurrenceId = null;
        }
        setLinkPreview((current) =>
          current && current.trigger === documentLink
            ? null
            : { trigger: documentLink, documentId, blockId, occurrenceId },
        );
        return;
      }
      const anchor = target.closest<HTMLAnchorElement>("a.kdoc-link");
      const href = anchor?.getAttribute("href") ?? "";
      if (!href.startsWith("#")) return;
      event.preventDefault();
      event.stopPropagation();
      const blockId = decodeURIComponent(href.slice(1));
      if (blockId) jumpToBlock(blockId);
    };

    useEffect(() => {
      if (!notice) return;
      const timer = window.setTimeout(() => setNotice(""), 2600);
      return () => window.clearTimeout(timer);
    }, [notice]);

    useEffect(() => {
      imageDisplay.current.onPreview = (info) =>
        setLightbox(
          info.src && !info.assetId
            ? {
                assetId: "",
                altText: info.altText,
                blockId: info.blockId,
                directSrc: info.src,
                caliberLabel: "外部图片",
              }
            : info,
        );
      return () => {
        imageDisplay.current.onPreview = undefined;
      };
    }, [imageDisplay]);

    const insertAnchorPos = (anchor?: number | null) =>
      anchor ?? selectionDeepestBlockPos(editor);

    const insertBlockAt = (
      pos: number,
      content: JSONContent,
      placement: boolean | BlockInsertPlacement = false,
    ) => {
      insertKdocBlock(editor, content, pos, placement);
    };

    const appendSiblingTab = () => {
      const tabsType = editor.schema.nodes.tabs;
      const tabType = editor.schema.nodes.tab;
      const paragraphType = editor.schema.nodes.paragraph;
      if (!tabsType || !tabType || !paragraphType) return;
      const { $from } = editor.state.selection;
      for (let depth = $from.depth; depth > 0; depth -= 1) {
        if ($from.node(depth).type !== tabType) continue;
        const parent = $from.node(depth - 1);
        const insertPos = $from.after(depth);
        const tab = tabType.create(
          { id: newBlockId(), label: `标签 ${parent.childCount + 1}` },
          paragraphType.create({ id: newBlockId() }),
        );
        editor.view.dispatch(editor.state.tr.insert(insertPos, tab));
        editor.commands.focus(insertPos + 2);
        return;
      }
    };

    const editorContentWidth = (): number | null => {
      const dom = editor?.view?.dom;
      if (!dom) return null;
      const cs = window.getComputedStyle(dom);
      const padL = Number.parseFloat(cs.paddingLeft || "0") || 0;
      const padR = Number.parseFloat(cs.paddingRight || "0") || 0;
      const w = dom.clientWidth - padL - padR;
      return Number.isFinite(w) && w > 0 ? w : null;
    };

    const keepBlockInPlaceAfterReplace = (blockId: string) => {
      const container = findScrollParent(rootRef.current);
      const selector = `[data-block-id="${CSS.escape(blockId)}"]`;
      const beforeEl = editor.view.dom.querySelector<HTMLElement>(selector);
      const savedScrollTop = container?.scrollTop ?? window.scrollY;
      const savedScrollLeft = container?.scrollLeft ?? window.scrollX;
      let wasVisible = false;
      let beforeOffsetTop: number | null = null;
      if (beforeEl) {
        const rect = beforeEl.getBoundingClientRect();
        const viewTop = container ? container.getBoundingClientRect().top : 0;
        const viewBottom = container
          ? container.getBoundingClientRect().bottom
          : window.innerHeight;
        wasVisible = rect.bottom >= viewTop && rect.top <= viewBottom;
        beforeOffsetTop = rect.top - viewTop;
      }

      const restore = () => {
        if (editor.isDestroyed) return;
        const currentEl = editor.view.dom.querySelector<HTMLElement>(selector);
        if (container) {
          container.scrollTop = savedScrollTop;
          container.scrollLeft = savedScrollLeft;
          if (currentEl) {
            if (wasVisible && beforeOffsetTop !== null) {
              const delta =
                currentEl.getBoundingClientRect().top -
                container.getBoundingClientRect().top -
                beforeOffsetTop;
              if (Math.abs(delta) > 2) {
                container.scrollTop = Math.max(0, container.scrollTop + delta);
              }
            } else if (!wasVisible) {
              currentEl.scrollIntoView({ block: "center" });
            }
          }
        } else {
          window.scrollTo(savedScrollLeft, savedScrollTop);
          if (currentEl && !wasVisible) {
            currentEl.scrollIntoView({ block: "center" });
          }
        }
      };

      return () => {
        restore();
        requestAnimationFrame(() => {
          restore();
          requestAnimationFrame(restore);
        });
      };
    };

    const insertExternalImageAt = (
      src: string,
      altText: string | undefined,
      anchor?: number | null,
      sizeHint?: ImageAssetSizeHint,
      placement: boolean | BlockInsertPlacement = false,
    ) => {
      const safe = isSafeRenderImageSrc(src, {
        allowRelative: true,
        ...imageSrcPolicyRef.current,
      });
      if (!safe) return;
      const attrs: Record<string, unknown> = {
        id: newBlockId(),
        src: safe,
      };
      if (altText !== undefined) attrs.altText = altText;
      const defaultWidth = resolveDefaultInsertWidth(
        editorContentWidth(),
        sizeHint,
      );
      if (defaultWidth !== undefined) attrs.width = defaultWidth;
      insertBlockAt(
        insertAnchorPos(anchor),
        {
          type: "image",
          attrs,
        },
        placement,
      );
    };

    const insertImageAsset = (
      assetId: string,
      altText: string | undefined,
      assetVersion: number,
      anchor?: number | null,
      sizeHint?: ImageAssetSizeHint,
      placement: boolean | BlockInsertPlacement = false,
    ) => {
      const attrs: Record<string, unknown> = {
        id: newBlockId(),
        assetId,
      };
      if (altText !== undefined) attrs.altText = altText;
      const defaultWidth = resolveDefaultInsertWidth(
        editorContentWidth(),
        sizeHint,
      );
      if (defaultWidth !== undefined) attrs.width = defaultWidth;
      imageDisplay.current.record.pin(
        attrs.id as string,
        assetId,
        assetVersion,
      );
      insertBlockAt(
        insertAnchorPos(anchor),
        {
          type: "image",
          attrs,
        },
        placement,
      );
    };

    const runImageUploads = async (
      files: File[],
      anchor: number | null = null,
      placement: boolean | BlockInsertPlacement = false,
    ) => {
      const batch = files.map((file) => ({
        id: shortId(),
        name: file.name || "pasted-image",
        file,
      }));
      setUploads((prev) => [
        ...prev,
        ...batch.map(({ id, name }) => ({
          id,
          name,
          status: "uploading" as const,
        })),
      ]);
      for (const item of batch) {
        try {
          const validation = validateUploadFile(item.file);
          if (!validation.ok) {
            throw new Error(
              validation.reason === "too-large"
                ? "图片超过 8 MiB 上限"
                : validation.reason === "empty"
                  ? "空文件无法上传"
                  : "不是可显示的图片文件",
            );
          }
          if (!uploadRef.current) throw new Error("未配置图片上传");
          const uploaded = (await uploadRef.current(item.file)) as {
            assetId?: string;
            assetVersion?: number;
            src?: string;
            mediaType?: string;
            width?: number;
            height?: number;
          };
          const inferredMediaType =
            uploaded.mediaType ??
            (item.file.type === "image/svg+xml" ||
            item.file.name.toLowerCase().endsWith(".svg")
              ? "image/svg+xml"
              : undefined);
          const sizeHint = {
            mediaType: inferredMediaType,
            width: uploaded.width,
            height: uploaded.height,
          };
          if (uploaded.assetId) {
            insertImageAsset(
              uploaded.assetId,
              undefined,
              uploaded.assetVersion ?? 1,
              anchor,
              sizeHint,
              placement,
            );
          } else if (uploaded.src) {
            insertExternalImageAt(
              uploaded.src,
              undefined,
              anchor,
              sizeHint,
              placement,
            );
          } else {
            throw new Error("图片上传返回结果缺少 assetId 或 src");
          }
          setUploads((prev) => prev.filter((u) => u.id !== item.id));
        } catch (err) {
          setUploads((prev) =>
            prev.map((u) =>
              u.id === item.id
                ? {
                    ...u,
                    status: "failed" as const,
                    error: describeUploadFailure(err),
                  }
                : u,
            ),
          );
        }
      }
    };
    startImageUploadsRef.current = (files) => void runImageUploads(files);

    const runExternalImageImports = async (items: PastedExternalImage[]) => {
      if (items.length === 0) return;
      const canDirectExternal =
        imageSourceModeRef.current === "external-allowed";
      if (
        !uploadRef.current &&
        !importExternalImageRef.current &&
        !canDirectExternal
      )
        return;

      if (
        canDirectExternal &&
        !uploadRef.current &&
        !importExternalImageRef.current
      ) {
        if (!editor || editor.isDestroyed || !editor.isEditable) return;
        const imageType = editor.state.schema.nodes.image;
        if (!imageType) return;
        for (const item of items) {
          const safe = isSafeRenderImageSrc(item.src, {
            allowRelative: true,
            ...imageSrcPolicyRef.current,
          });
          const slotPos = getImageImportSlotPos(editor.state, item.slotId);
          const tr = editor.state.tr;
          if (safe) {
            const rawPos = slotPos ?? insertAnchorPos(null);
            const insertPos =
              resolveImageInsertPos(
                editor.state.doc,
                editor.state.schema,
                rawPos,
              ) ?? editor.state.doc.content.size;
            tr.insert(
              insertPos,
              imageType.create({
                id: newBlockId(),
                src: safe,
                ...(item.alt ? { altText: item.alt } : {}),
              }),
            );
          }
          tr.setMeta(imageImportPluginKey, {
            type: "remove",
            slotId: item.slotId,
          });
          editor.view.dispatch(tr);
        }
        return;
      }

      const batch = items.map((item) => ({
        id: shortId(),
        item,
      }));
      setUploads((prev) => [
        ...prev,
        ...batch.map(({ id, item }) => ({
          id,
          name: item.label || "外部图片",
          status: "uploading" as const,
        })),
      ]);

      type UploadedImage = {
        assetId?: string;
        assetVersion?: number;
        src?: string;
        mediaType?: string;
        width?: number;
        height?: number;
      };
      const inFlight = new Map<string, Promise<UploadedImage>>();

      const fetchAndUploadOne = (
        item: PastedExternalImage,
      ): Promise<UploadedImage> => {
        const existing = inFlight.get(item.src);
        if (existing) return existing;
        const promise = (async (): Promise<UploadedImage> => {
          if (item.src.startsWith("data:")) {
            const file = extractDataUriImageFile(item.src, item.label);
            if (!file) throw new Error("粘贴图片格式不受支持或超过 8 MiB 上限");
            const validation = validateUploadFile(file);
            if (!validation.ok) {
              throw new Error(
                validation.reason === "too-large"
                  ? "图片超过 8 MiB 上限"
                  : validation.reason === "empty"
                    ? "空文件无法上传"
                    : "不是可显示的图片文件",
              );
            }
            if (!uploadRef.current) throw new Error("未配置图片上传");
            return await uploadRef.current(file);
          }
          if (item.src.startsWith("blob:")) {
            const res = await fetch(item.src);
            if (!res.ok) throw new Error("读取粘贴图片失败");
            const blob = await res.blob();
            const file = new File([blob], item.label || "pasted-image", {
              type: blob.type || "image/png",
            });
            const validation = validateUploadFile(file);
            if (!validation.ok) {
              throw new Error(
                validation.reason === "too-large"
                  ? "图片超过 8 MiB 上限"
                  : validation.reason === "empty"
                    ? "空文件无法上传"
                    : "不是可显示的图片文件",
              );
            }
            if (!uploadRef.current) throw new Error("未配置图片上传");
            return await uploadRef.current(file);
          }
          if (importExternalImageRef.current) {
            return await importExternalImageRef.current({
              url: item.src,
              ...(item.alt ? { altText: item.alt } : {}),
            });
          }
          const res = await fetch(item.src);
          if (!res.ok) throw new Error("外部图片下载失败");
          const blob = await res.blob();
          const file = new File([blob], item.label || "pasted-image", {
            type: blob.type || "image/png",
          });
          const validation = validateUploadFile(file);
          if (!validation.ok) throw new Error("不是可显示的图片文件");
          if (!uploadRef.current) throw new Error("未配置图片上传");
          return await uploadRef.current(file);
        })();
        inFlight.set(item.src, promise);
        return promise;
      };

      const queue = [...batch];
      const workers = Array.from(
        { length: Math.min(EXTERNAL_IMAGE_IMPORT_CONCURRENCY, queue.length) },
        async () => {
          while (queue.length > 0) {
            const entry = queue.shift();
            if (!entry) break;
            const { id, item } = entry;
            try {
              const uploaded = await fetchAndUploadOne(item);
              if (!editor || editor.isDestroyed || !editor.isEditable) {
                if (editor && !editor.isDestroyed) {
                  editor.view.dispatch(
                    editor.view.state.tr.setMeta(imageImportPluginKey, {
                      type: "remove",
                      slotId: item.slotId,
                    }),
                  );
                }
                setUploads((prev) => prev.filter((u) => u.id !== id));
                continue;
              }
              const imageType = editor.state.schema.nodes.image;
              if (!imageType) throw new Error("当前文档不支持插入图片");

              const slotPos = getImageImportSlotPos(editor.state, item.slotId);
              const rawPos = slotPos ?? insertAnchorPos(null);
              const insertPos =
                resolveImageInsertPos(
                  editor.state.doc,
                  editor.state.schema,
                  rawPos,
                ) ?? editor.state.doc.content.size;

              const attrs: Record<string, unknown> = {
                id: newBlockId(),
                ...(uploaded.assetId
                  ? { assetId: uploaded.assetId }
                  : { src: uploaded.src }),
              };
              if (!uploaded.assetId && !uploaded.src) {
                throw new Error("外部图片导入结果缺少 assetId 或 src");
              }
              if (item.alt) attrs.altText = item.alt;
              const defaultWidth = resolveDefaultInsertWidth(
                editorContentWidth(),
                {
                  mediaType: uploaded.mediaType,
                  width: uploaded.width,
                  height: uploaded.height,
                },
              );
              if (defaultWidth !== undefined) attrs.width = defaultWidth;

              if (uploaded.assetId) {
                imageDisplay.current.record.pin(
                  attrs.id as string,
                  uploaded.assetId,
                  uploaded.assetVersion ?? 1,
                );
              }
              const tr = editor.state.tr.insert(
                insertPos,
                imageType.create(attrs),
              );
              tr.setMeta(imageImportPluginKey, {
                type: "remove",
                slotId: item.slotId,
              });
              editor.view.dispatch(tr);
              setUploads((prev) => prev.filter((u) => u.id !== id));
            } catch (err) {
              if (editor && !editor.isDestroyed) {
                editor.view.dispatch(
                  editor.view.state.tr.setMeta(imageImportPluginKey, {
                    type: "remove",
                    slotId: item.slotId,
                  }),
                );
              }
              setUploads((prev) =>
                prev.map((u) =>
                  u.id === id
                    ? {
                        ...u,
                        status: "failed" as const,
                        error: describeUploadFailure(err),
                      }
                    : u,
                ),
              );
            }
          }
        },
      );
      await Promise.all(workers);
    };
    startExternalImageImportsRef.current = (items) =>
      void runExternalImageImports(items);

    const closeAllShellOverlays = (focusEditor = true) => {
      blockShellCloseOverlaysRef.current?.();
      if (focusEditor && editor && !editor.isDestroyed) editor.view.focus();
    };

    const openAiSession = (
      triggerMode: AiTriggerMode,
      opts?: {
        blockPos?: number | null;
        coords?: { top: number; left: number };
        initialAction?: KdocAiAction;
      },
    ) => {
      if (!editor || !aiEnabled) return;
      const active = getActiveElementInRoot(rootRef.current ?? document);
      aiRestoreFocusRef.current = active instanceof HTMLElement ? active : null;
      const anchor = captureAiAnchor(editor.state, triggerMode, opts?.blockPos);
      const pageWidth = stageOf(rootRef.current)?.clientWidth ?? 720;
      const rawLeft = opts?.coords?.left ?? 16;
      const clampedLeft = Math.max(
        8,
        Math.min(rawLeft, Math.max(8, pageWidth - 472)),
      );
      const rawTop = opts?.coords?.top ?? 44;
      closeAllShellOverlays(false);
      setAiSession({
        anchor,
        styleAnchor: {
          top: Math.max(8, rawTop),
          left: clampedLeft,
          stageWidth: pageWidth,
        },
        initialAction: opts?.initialAction,
      });
    };

    useEffect(() => {
      if (!editor) return;
      const hadSession = hadAiSessionRef.current;
      hadAiSessionRef.current = Boolean(aiSession);
      setAiAnchorHighlight(editor, aiSession?.anchor ?? null);
      if (!aiSession && hadSession) {
        setAiLiveStream(editor, null);
      } else if (!aiSession && externalLiveStreamRef.current) {
        setDocumentLiveStream(editor, externalLiveStreamRef.current);
      }
      return () => {
        setAiAnchorHighlight(editor, null);
        if (hadAiSessionRef.current) {
          setAiLiveStream(editor, null);
        }
      };
    }, [editor, aiSession]);

    const focusEditorIfMounted = () => {
      if (editor && !editor.isDestroyed) {
        editor.view?.focus();
      }
    };
    const closeAiSession = (applied = false) => {
      setAiSession(null);
      if (applied) {
        aiRestoreFocusRef.current = null;
        focusEditorIfMounted();
        requestAnimationFrame(() => {
          focusEditorIfMounted();
        });
        return;
      }
      if (editor && !editor.isDestroyed && editor.view) {
        const collapsed = collapseAiSelection(
          editor.state,
          aiSession?.anchor.to ?? editor.state.selection.to,
        );
        if (collapsed) editor.view.dispatch(collapsed);
      }
      const restore = aiRestoreFocusRef.current;
      aiRestoreFocusRef.current = null;
      const restoreExternal =
        restore &&
        restore.isConnected &&
        !restore.closest(".editor-menu") &&
        !restore.closest("[data-kdoc-editor] .tiptap")
          ? restore
          : null;
      if (restoreExternal) {
        restoreExternal.focus({ preventScroll: true });
      } else {
        focusEditorIfMounted();
      }
      requestAnimationFrame(() => {
        if (restoreExternal && restoreExternal.isConnected) {
          restoreExternal.focus({ preventScroll: true });
          return;
        }
        focusEditorIfMounted();
      });
    };

    const blockIdAt = (pos: number): string | null => {
      const id = safeNodeAt(editor.state.doc, pos)?.attrs?.id;
      return typeof id === "string" ? id : null;
    };

    const insert = (
      kind: string,
      anchor?: number | null,
      placement: boolean | BlockInsertPlacement = false,
    ) => {
      const targetPos = insertAnchorPos(anchor);
      if (!canInsertBlockKindAt(editor.state, targetPos, kind, restriction)) {
        closeAllShellOverlays();
        return;
      }
      const forceAfter = placement === true || placement === "after";
      if (kind === "image") {
        const opensExternalDialog =
          !callbacksRef.current.onRequestAsset &&
          imageSourceModeRef.current === "external-allowed";
        closeAllShellOverlays(!opensExternalDialog);
        pendingInsertAnchor.current = anchor ?? null;
        pendingInsertPlacement.current = placement;
        if (callbacksRef.current.onRequestAsset) {
          callbacksRef.current.onRequestAsset({
            kind: "image",
            mode: "insert",
            blockId: blockIdAt(targetPos),
          });
        } else if (imageSourceModeRef.current === "external-allowed") {
          setExternalImageError("");
          setExternalImageDialogOpen(true);
        }
        return;
      }
      if (kind === "attachment") {
        closeAllShellOverlays();
        pendingInsertAnchor.current = anchor ?? null;
        pendingInsertPlacement.current = placement;
        callbacksRef.current.onRequestAsset?.({
          kind: "attachment",
          mode: "insert",
          blockId: blockIdAt(targetPos),
        });
        return;
      }
      if (kind === "image-upload") {
        closeAllShellOverlays();
        pendingInsertAnchor.current = anchor ?? null;
        pendingInsertPlacement.current = placement;
        uploadInputRef.current?.click();
        return;
      }
      if (kind === "documentRef") {
        closeAllShellOverlays();
        pendingInsertAnchor.current = anchor ?? null;
        pendingInsertPlacement.current = placement;
        callbacksRef.current.onRequestDocumentRef?.(blockIdAt(targetPos) ?? "");
        return;
      }
      if (kind === "snippetRef") {
        closeAllShellOverlays();
        pendingInsertAnchor.current = anchor ?? null;
        pendingInsertPlacement.current = placement;
        callbacksRef.current.onRequestSnippetRef?.(blockIdAt(targetPos) ?? "");
        return;
      }
      if (kind === "drawingBlock") {
        const targetBlockId = blockIdAt(targetPos);
        closeAllShellOverlays();
        const openEditor =
          effectivePreviewHostRef.current?.drawings?.openDrawingEditor;
        if (!openEditor) return;
        void openEditor({
          mode: "create",
          blockId: targetBlockId,
        }).then((saved) => {
          if (!saved || editor.isDestroyed) return;
          const clampedPos = Math.min(targetPos, editor.state.doc.content.size);
          insertBlockAt(
            clampedPos,
            {
              type: "drawingBlock",
              attrs: {
                id: newBlockId(),
                drawingId: saved.drawingId,
                version: saved.version,
                ...(saved.title?.trim() ? { title: saved.title.trim() } : {}),
              },
            },
            placement,
          );
        });
        return;
      }
      if (
        kind === "table" &&
        blockShellOpenTablePickerRef.current?.(anchor, placement)
      ) {
        return;
      }
      if (
        kind === "columns" &&
        blockShellOpenColumnsPickerRef.current?.(anchor, placement)
      ) {
        return;
      }
      if (kind === "inlineMath") {
        closeAllShellOverlays(false);
        const anchorNode = safeNodeAt(editor.state.doc, targetPos);
        const { selection } = editor.state;
        const selectionInsideAnchor =
          selection.from >= targetPos &&
          anchorNode &&
          selection.to <= targetPos + anchorNode.nodeSize;
        if (
          !forceAfter &&
          placement !== "before" &&
          anchorNode?.type.inlineContent
        ) {
          const caretPos = selectionInsideAnchor
            ? selection.from
            : targetPos + 1 + anchorNode.content.size;
          const tr = editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, caretPos),
          );
          editor.view.dispatch(tr);
          inlineMathPopoverCloseRef.current?.();
          inlineMathPopoverCloseRef.current = openInlineMathCreationPopover(
            editor.view,
            {
              from: caretPos,
              to: caretPos,
              host: rootRef.current,
              onClose: () => {
                inlineMathPopoverCloseRef.current = null;
              },
            },
          );
          return;
        }
        const para = blockContent("paragraph");
        insertBlockAt(targetPos, para, placement);
        const insertedAt = editor.state.selection.from;
        inlineMathPopoverCloseRef.current?.();
        inlineMathPopoverCloseRef.current = openInlineMathCreationPopover(
          editor.view,
          {
            from: insertedAt,
            to: insertedAt,
            host: rootRef.current,
            onClose: () => {
              inlineMathPopoverCloseRef.current = null;
            },
          },
        );
        return;
      }
      const content =
        kind === "table"
          ? createTableContent(
              2,
              2,
              computeInitialTableColumnWidths(
                2,
                availableTableWidthOf(editor, targetPos),
              ),
            )
          : blockContent(kind);
      insertBlockAt(targetPos, content, placement);
      if (kind === "details" && typeof content.attrs?.id === "string") {
        const detailsEl = editor.view.dom.querySelector<HTMLDetailsElement>(
          `details.kdoc-details[data-block-id="${CSS.escape(content.attrs.id)}"]`,
        );
        if (detailsEl) detailsEl.open = true;
      }
      closeAllShellOverlays(kind !== "mathBlock" && kind !== "mermaidBlock");
    };

    openInlineMathAtSelectionRef.current = () => {
      if (!editor || editor.isDestroyed || !editor.isEditable) return;
      if (!editor.schema.nodes.inlineMath) return;
      const target = selectOrConvertInlineMath(editor.state);
      if (!target) return;
      if (target.kind === "edit") {
        const nodeDom = editor.view.nodeDOM(target.pos) as HTMLElement | null;
        nodeDom?.dispatchEvent(new CustomEvent("start-edit-math"));
        return;
      }
      if (target.kind === "convert") {
        const tr = applyInlineMathTransaction(
          editor.state,
          target.from,
          target.to,
          target.latex,
        );
        if (tr) {
          editor.view.dispatch(tr);
          const nodeDom = editor.view.nodeDOM(
            target.from,
          ) as HTMLElement | null;
          nodeDom?.dispatchEvent(new CustomEvent("start-edit-math"));
        }
        return;
      }
      inlineMathPopoverCloseRef.current?.();
      inlineMathPopoverCloseRef.current = openInlineMathCreationPopover(
        editor.view,
        {
          from: target.pos,
          to: target.pos,
          host: rootRef.current,
          onClose: () => {
            inlineMathPopoverCloseRef.current = null;
          },
        },
      );
    };

    openLinkDialogRef.current = () => {
      setLinkError("");
      setLinkOpen(true);
    };

    const blockActionAt = (
      pos: number,
      action: "duplicate" | "delete" | "up" | "down" | "cut" | "copy",
    ) => {
      const node = safeNodeAt(editor.state.doc, pos);
      if (!node) {
        closeAllShellOverlays();
        return;
      }
      if (action === "copy") {
        void copyBlockToClipboard(editor, pos).then((ok) => {
          setNotice(ok ? "已复制块内容" : "复制失败，请使用快捷键复制");
        });
        closeAllShellOverlays();
        return;
      }
      if (action === "cut") {
        void copyBlockToClipboard(editor, pos);
        const delTr = deleteBlockTransaction(editor.state, pos);
        if (delTr) editor.view.dispatch(delTr);
        setNotice("已剪切块内容");
        closeAllShellOverlays();
        return;
      }
      if (action === "delete") {
        const delTr = deleteBlockTransaction(editor.state, pos);
        if (delTr) editor.view.dispatch(delTr);
        closeAllShellOverlays();
        return;
      }
      if (action === "duplicate") {
        const dupTr = duplicateBlockTransaction(editor.state, pos, newBlockId);
        if (dupTr) editor.view.dispatch(dupTr);
        closeAllShellOverlays();
        return;
      }
      if (action === "up" || action === "down") {
        const moveTr = moveBlockTransaction(editor.state, pos, action);
        if (moveTr) editor.view.dispatch(moveTr);
        closeAllShellOverlays();
      }
    };

    const convertBlockAtPos = (pos: number, target: BlockConvertTarget) => {
      const tr = planBlockConvert(editor.state, pos, target, {}, restriction);
      if (tr) editor.view.dispatch(tr);
      closeAllShellOverlays();
    };

    const copyBlockLink = (blockIdOverride?: string) => {
      const blockId =
        blockIdOverride ??
        safeNodeAt(editor.state.doc, selectionDeepestBlockPos(editor))?.attrs
          ?.id;
      if (typeof blockId !== "string" || !blockId) {
        closeAllShellOverlays();
        return;
      }
      copyBlockLinkRef.current(blockId);
      closeAllShellOverlays();
    };

    detachSnippetRefFnRef.current = (blockId, body) => {
      if (!editor || editor.isDestroyed || !editor.isEditable) {
        return {
          inserted: false,
          degradedKinds: [],
          error: "编辑器当前不可编辑",
        };
      }
      const planned = planSnippetDetachTransaction(editor.state, blockId, body);
      if (!planned.tr) return planned.result;
      editor.view.dispatch(planned.tr.scrollIntoView());
      if (!editor.isDestroyed) editor.commands.focus();
      return planned.result;
    };

    useImperativeHandle(
      ref,
      () => ({
        insertImage(assetId, altText, assetVersion = 1, sizeHint) {
          if (!editor) return;
          const anchor = pendingInsertAnchor.current;
          const placement = pendingInsertPlacement.current;
          pendingInsertAnchor.current = null;
          pendingInsertPlacement.current = false;
          insertImageAsset(
            assetId,
            altText,
            assetVersion,
            anchor,
            sizeHint,
            placement,
          );
        },
        insertExternalImage(src, altText, sizeHint) {
          if (!editor || editor.isDestroyed) return;
          const anchor = pendingInsertAnchor.current;
          const placement = pendingInsertPlacement.current;
          pendingInsertAnchor.current = null;
          pendingInsertPlacement.current = false;
          insertExternalImageAt(src, altText, anchor, sizeHint, placement);
        },
        insertAttachment(assetId) {
          if (!editor) return;
          const anchor = pendingInsertAnchor.current;
          const placement = pendingInsertPlacement.current;
          pendingInsertAnchor.current = null;
          pendingInsertPlacement.current = false;
          insertBlockAt(
            insertAnchorPos(anchor),
            {
              type: "attachment",
              attrs: { id: newBlockId(), assetId },
            },
            placement,
          );
        },
        replaceAsset(blockId, assetId, altText, assetVersion, sizeHint) {
          if (!editor) return;
          let targetPos: number | null = null;
          let targetAttrs: Record<string, unknown> | null = null;
          editor.state.doc.descendants((node, pos) => {
            if (node.attrs?.id === blockId) {
              targetPos = pos;
              targetAttrs = node.attrs as Record<string, unknown>;
              return false;
            }
            return true;
          });
          if (targetPos === null || !targetAttrs) return;
          const targetNode = editor.state.doc.nodeAt(targetPos);
          const prevAssetId = (targetAttrs as Record<string, unknown>).assetId;
          const assetChanged = prevAssetId !== assetId;
          const nextAttrs: Record<string, unknown> = {
            ...(targetAttrs as Record<string, unknown>),
            assetId,
          };
          if (targetNode?.type.name === "image") {
            if (altText !== undefined) nextAttrs.altText = altText;
            else delete nextAttrs.altText;
            if (assetChanged) {
              delete nextAttrs.width;
              delete nextAttrs.height;
              const defaultWidth = resolveDefaultInsertWidth(
                editorContentWidth(),
                sizeHint,
              );
              if (defaultWidth !== undefined) nextAttrs.width = defaultWidth;
            }
            if (assetVersion !== undefined)
              imageDisplay.current.record.pin(blockId, assetId, assetVersion);
          }
          const keepScroll = keepBlockInPlaceAfterReplace(blockId);
          const tr = editor.state.tr.setNodeMarkup(
            targetPos,
            undefined,
            nextAttrs,
          );
          if (targetNode?.type.name === "image") {
            try {
              tr.setSelection(NodeSelection.create(tr.doc, targetPos));
            } catch {
              /* ignore selection fallback */
            }
          }
          editor.view.dispatch(tr);
          keepScroll();
        },
        insertSnippetRef(snippetId, revision) {
          if (!editor || !editor.isEditable || !editor.schema.nodes.snippetRef)
            return;
          const anchor = pendingInsertAnchor.current;
          const placement = pendingInsertPlacement.current;
          pendingInsertAnchor.current = null;
          pendingInsertPlacement.current = false;
          insertBlockAt(
            insertAnchorPos(anchor),
            {
              type: "snippetRef",
              attrs: { id: newBlockId(), snippetId, revision },
            },
            placement,
          );
        },
        insertSnippetCopy(body) {
          const anchor = pendingInsertAnchor.current;
          const placement = pendingInsertPlacement.current;
          pendingInsertAnchor.current = null;
          pendingInsertPlacement.current = false;
          if (!editor || editor.isDestroyed || !editor.isEditable) {
            return {
              inserted: false,
              degradedKinds: [],
              error: "编辑器当前不可编辑",
            };
          }
          const planned = planSnippetCopyInsertTransaction(
            editor.state,
            insertAnchorPos(anchor),
            body,
            placement === true || placement === "after",
          );
          if (!planned.tr) return planned.result;
          editor.view.dispatch(planned.tr.scrollIntoView());
          if (!editor.isDestroyed) editor.commands.focus();
          return planned.result;
        },
        detachSnippetRef(blockId, body) {
          return detachSnippetRefFnRef.current(blockId, body);
        },
        insertDocumentRef(documentId, blockId) {
          if (!editor?.isEditable || !blockId) return;
          const anchor = pendingInsertAnchor.current;
          const placement = pendingInsertPlacement.current;
          pendingInsertAnchor.current = null;
          pendingInsertPlacement.current = false;
          editor.view.dispatch(closeHistory(editor.state.tr));
          insertBlockAt(
            insertAnchorPos(anchor),
            {
              type: "documentRef",
              attrs: {
                id: newBlockId(),
                documentId,
                blockId,
              },
            },
            placement,
          );
        },
        changeDocumentRef(referenceId, target) {
          if (!editor?.isEditable) return;
          let position: number | undefined;
          editor.state.doc.descendants((node, pos) => {
            if (
              node.type.name === "documentRef" &&
              node.attrs.id === referenceId
            ) {
              position = pos;
              return false;
            }
            return position === undefined;
          });
          if (position === undefined) return;
          const node = editor.state.doc.nodeAt(position);
          if (!node) return;
          const transaction = closeHistory(editor.state.tr);
          if (target) {
            transaction.setNodeMarkup(position, undefined, {
              ...node.attrs,
              documentId: target.documentId,
              blockId: target.blockId,
            });
          } else {
            transaction.delete(position, position + node.nodeSize);
          }
          editor.view.focus();
          editor.view.dispatch(transaction);
        },
        updateSnippetRevision(blockId, revision) {
          if (!editor) return;
          let targetPos: number | null = null;
          let targetAttrs: Record<string, unknown> | null = null;
          editor.state.doc.descendants((node, pos) => {
            if (node.type.name === "snippetRef" && node.attrs?.id === blockId) {
              targetPos = pos;
              targetAttrs = node.attrs as Record<string, unknown>;
              return false;
            }
            return true;
          });
          if (targetPos !== null && targetAttrs) {
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(targetPos, undefined, {
                ...(targetAttrs as Record<string, unknown>),
                revision,
              }),
            );
          }
        },
        scrollToBlock(blockId, options) {
          if (!editor || editor.isDestroyed || !blockId) return false;
          const escaped =
            typeof CSS !== "undefined" && typeof CSS.escape === "function"
              ? CSS.escape(blockId)
              : blockId.replace(/["\\]/g, "\\$&");
          const selector = `[data-block-id="${escaped}"]`;
          let el = editor.view.dom.querySelector<HTMLElement>(selector);
          if (!el) {
            let foundPos: number | null = null;
            editor.state.doc.descendants((node, pos) => {
              if (foundPos !== null) return false;
              if (node.attrs?.id === blockId) {
                foundPos = pos;
                return false;
              }
              return true;
            });
            if (foundPos !== null) {
              const domNode = editor.view.nodeDOM(foundPos);
              if (domNode instanceof HTMLElement) el = domNode;
            }
          }
          if (!el) return false;
          revealTabSection(el);
          if (scrollHighlightTimerRef.current) {
            window.clearTimeout(scrollHighlightTimerRef.current);
            scrollHighlightTimerRef.current = 0;
          }
          const highlightMs = options?.highlightMs ?? 2600;
          if (highlightMs > 0) {
            editor.view.dispatch(
              editor.view.state.tr
                .setMeta(blockHighlightKey, {
                  blockId,
                  inline: null,
                })
                .setMeta("addToHistory", false),
            );
          }
          el.scrollIntoView?.({ block: "center" });
          if (highlightMs > 0) {
            scrollHighlightTimerRef.current = window.setTimeout(() => {
              if (editor.isDestroyed) return;
              editor.view.dispatch(
                editor.view.state.tr
                  .setMeta(blockHighlightKey, {
                    blockId: null,
                    inline: null,
                  })
                  .setMeta("addToHistory", false),
              );
              scrollHighlightTimerRef.current = 0;
            }, highlightMs);
          }
          return true;
        },
        scrollToAnnotation(threadId) {
          return scrollToAnnotationInEditor(editor, threadId, {
            pulse: true,
            pulseTimerRef: annotationPulseTimerRef,
          });
        },
        scrollToDraftAnnotation() {
          return scrollToDraftAnnotationInEditor(editor, {
            pulse: true,
            pulseTimerRef: annotationPulseTimerRef,
          });
        },
        setLiveStream(live) {
          externalLiveStreamRef.current = live;
          setDocumentLiveStream(editor, live);
          if (live?.streaming && editor && !editor.isDestroyed && editor.view) {
            requestAnimationFrame(() => {
              if (!editor || editor.isDestroyed || !editor.view) return;
              const caret = editor.view.dom.querySelector<HTMLElement>(
                '[data-testid="kdoc-ai-live-stream"] .kdoc-ai-stream-caret',
              );
              if (!caret) return;
              const rect = caret.getBoundingClientRect();
              const container = findScrollParent(rootRef.current);
              const viewBottom = container
                ? container.getBoundingClientRect().bottom
                : window.innerHeight;
              if (rect.bottom > viewBottom - 24) {
                caret.scrollIntoView({ block: "nearest" });
              }
            });
          }
        },
        replaceDocument(next, options) {
          if (!editor) return false;
          return replaceKdocDocumentInEditor(editor, next, options, {
            imageSourceMode: imageSourceModeRef.current,
            withSuppressedUpdate: (suppress, run) => {
              if (!suppress) {
                run();
                return;
              }
              suppressUpdateEmitRef.current = true;
              try {
                run();
              } finally {
                suppressUpdateEmitRef.current = false;
              }
            },
            getScrollContainer: () => findScrollParent(rootRef.current),
            onAfterReplace: () => {
              syncToc(editor);
              syncContextual(editor);
            },
          });
        },
        replaceKdocDocument(kdocDoc, options) {
          if (!editor) return false;
          return replaceKdocDocumentInEditor(editor, kdocDoc, options, {
            imageSourceMode: imageSourceModeRef.current,
            withSuppressedUpdate: (suppress, run) => {
              if (!suppress) {
                run();
                return;
              }
              suppressUpdateEmitRef.current = true;
              try {
                run();
              } finally {
                suppressUpdateEmitRef.current = false;
              }
            },
            getScrollContainer: () => findScrollParent(rootRef.current),
            onAfterReplace: () => {
              syncToc(editor);
              syncContextual(editor);
            },
          });
        },
        appendKdocDocument(kdocDoc) {
          if (!editor) return false;
          return applyWholeDocumentKdocToEditor(editor, kdocDoc, "append");
        },
        getJSON() {
          if (!editor || editor.isDestroyed) return null;
          return editorJSON(editor);
        },
        getKdoc() {
          const json =
            editor && !editor.isDestroyed ? editorJSON(editor) : initialContent;
          return tiptapJsonToKdocDocument(json, {
            imageSourceMode: imageSourceModeRef.current,
          });
        },
        getHtml() {
          const json =
            editor && !editor.isDestroyed ? editorJSON(editor) : initialContent;
          return tiptapJsonToHtml(json, {
            resourceAdapter: resourceAdapterRef.current,
            imageSourceMode: imageSourceModeRef.current,
            ...imageSrcPolicyRef.current,
            locale: localeRef.current,
          });
        },
        async getHtmlAsync() {
          const json =
            editor && !editor.isDestroyed ? editorJSON(editor) : initialContent;
          return await tiptapJsonToHtmlAsync(json, {
            resourceAdapter: resourceAdapterRef.current,
            imageSourceMode: imageSourceModeRef.current,
            ...imageSrcPolicyRef.current,
            locale: localeRef.current,
          });
        },
        getValue() {
          const json =
            editor && !editor.isDestroyed ? editorJSON(editor) : initialContent;
          const mode = imageSourceModeRef.current;
          const kdoc = tiptapJsonToKdocDocument(json, {
            imageSourceMode: mode,
          });
          const html = tiptapJsonToHtml(json, {
            resourceAdapter: resourceAdapterRef.current,
            imageSourceMode: mode,
            ...imageSrcPolicyRef.current,
            locale: localeRef.current,
          });
          return { kdoc, tiptap: json, html };
        },
        setValue(input, format) {
          if (!editor || editor.isDestroyed) return false;
          const resolvedFormat = format ?? detectEditorValueFormat(input);
          const normalized = normalizeEditorInputToTiptap(input, {
            format: resolvedFormat,
            imageSourceMode: imageSourceModeRef.current,
            resourceAdapter: resourceAdapterRef.current,
            ...imageSrcPolicyRef.current,
          });
          if (normalized.warnings.length > 0) {
            callbacksRef.current.onImportWarnings?.(normalized.warnings);
          }
          try {
            const parsedDoc = editor.state.schema.nodeFromJSON(
              contentForEditor(normalized.tiptap),
            );
            const tr = editor.state.tr
              .replaceWith(0, editor.state.doc.content.size, parsedDoc.content)
              .setMeta("addToHistory", false)
              .setMeta(annotationHighlightKey, { resetLiveAnchors: true });
            suppressUpdateEmitRef.current = true;
            try {
              editor.view.dispatch(tr);
            } finally {
              suppressUpdateEmitRef.current = false;
            }
            syncToc(editor);
            syncContextual(editor);
            return true;
          } catch {
            return false;
          }
        },
        setHtml(html) {
          if (!editor || editor.isDestroyed) return false;
          const normalized = normalizeEditorInputToTiptap(html, {
            format: "html",
            imageSourceMode: imageSourceModeRef.current,
            resourceAdapter: resourceAdapterRef.current,
            ...imageSrcPolicyRef.current,
          });
          if (normalized.warnings.length > 0) {
            callbacksRef.current.onImportWarnings?.(normalized.warnings);
          }
          try {
            const parsedDoc = editor.state.schema.nodeFromJSON(
              contentForEditor(normalized.tiptap),
            );
            const tr = editor.state.tr
              .replaceWith(0, editor.state.doc.content.size, parsedDoc.content)
              .setMeta("addToHistory", false)
              .setMeta(annotationHighlightKey, { resetLiveAnchors: true });
            suppressUpdateEmitRef.current = true;
            try {
              editor.view.dispatch(tr);
            } finally {
              suppressUpdateEmitRef.current = false;
            }
            syncToc(editor);
            syncContextual(editor);
            return true;
          } catch {
            return false;
          }
        },
        focus() {
          if (editor && !editor.isDestroyed) editor.chain().focus().run();
        },
        undo() {
          if (editor) undo(editor.state, editor.view.dispatch);
        },
        redo() {
          if (editor) redo(editor.state, editor.view.dispatch);
        },
        canUndo() {
          return editor ? undo(editor.state) : false;
        },
        canRedo() {
          return editor ? redo(editor.state) : false;
        },
        clearHistory() {
          return editor ? clearEditorHistory(editor) : false;
        },
        setBlockPermissions(config, nextConstraint) {
          if (!editor || editor.isDestroyed) return;
          setBlockPermissions(editor.view, config, nextConstraint);
        },
      }),
      [editor],
    );

    if (!editor) return null;

    const showNotice = (msg: string) => {
      setNotice(msg);
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = window.setTimeout(() => {
        setNotice("");
        noticeTimerRef.current = 0;
      }, 3000);
    };

    const triggerSelectionAnnotation = (source: AnnotationCreateSource) => {
      if (!canAnnotate) return;
      const result = extractAnnotationAnchorFromSelection(
        editor.state.doc,
        editor.state.selection,
        { overflowMode: "reject" },
      );
      if (result.ok && result.anchor) {
        callbacksRef.current.onRequestCreateAnnotation?.({
          anchor: result.anchor,
          source,
          blockId:
            result.anchor.kind === "block"
              ? result.anchor.blockId
              : result.anchor.startBlockId,
        });
        return;
      }
      if (result.reason === "exceeds_max_length") {
        showNotice(result.message ?? "单次划词批注最多支持 1000 个字符");
      }
    };

    const triggerBlockAnnotation = (
      target: number | string,
      source: AnnotationCreateSource,
    ) => {
      if (!canAnnotate) return;
      const result = extractBlockAnnotationAnchor(editor.state.doc, target);
      if (result.ok && result.anchor) {
        callbacksRef.current.onRequestCreateAnnotation?.({
          anchor: result.anchor,
          source,
          blockId:
            result.anchor.kind === "block" ? result.anchor.blockId : null,
        });
      }
    };

    requestBlockAnnotationRef.current = (blockId: string) => {
      triggerBlockAnnotation(blockId, "code_block_bar");
    };

    copyBlockLinkRef.current = (blockId: string) => {
      if (!blockId) return;
      if (callbacksRef.current.onCopyBlockLink) {
        callbacksRef.current.onCopyBlockLink(blockId);
        setBlockLinkCopied(true);
        showNotice("块链接已复制到剪贴板");
        return;
      }
      const base =
        typeof window !== "undefined"
          ? (window.location.href.split("#")[0] ?? "")
          : "";
      const url = `${base}#${encodeURIComponent(blockId)}`;
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(url).then(
          () => {
            setBlockLinkCopied(true);
            showNotice("块链接已复制到剪贴板");
          },
          () => {
            showNotice("复制块链接失败，请检查浏览器剪贴板权限");
          },
        );
        return;
      }
      if (typeof document !== "undefined") {
        const input = document.createElement("textarea");
        input.value = url;
        input.setAttribute("readonly", "true");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        const ok = document.execCommand("copy");
        input.remove();
        if (ok) {
          setBlockLinkCopied(true);
          showNotice("块链接已复制到剪贴板");
          return;
        }
      }
      showNotice("当前环境不支持自动复制剪贴板");
    };

    previewDrawingRef.current = (target) => {
      const directSrc =
        target.src ||
        effectivePreviewHostRef.current?.drawings?.getRevisionSvgUrl(
          target.drawingId,
          target.version,
        );
      if (!directSrc) return;
      setLightbox({
        assetId: target.drawingId,
        blockId: target.blockId,
        altText: target.title ?? "",
        directSrc,
        caliberLabel: `画板版本 v${target.version}`,
        lightSurface: true,
      });
    };

    const findContextNodePos = (typeName: string): number | null => {
      const sel = editor.state.selection;
      if (sel instanceof NodeSelection && sel.node.type.name === typeName) {
        return sel.from;
      }
      const { $from } = sel;
      for (let depth = $from.depth; depth >= 1; depth -= 1) {
        if ($from.node(depth).type.name === typeName) {
          return $from.before(depth);
        }
      }
      return null;
    };
    const canEditContextNode = (typeName: string): boolean => {
      const pos = findContextNodePos(typeName);
      return pos !== null && canEditBlockAt(editor.state, pos);
    };
    const inColumns = Boolean(columnsMetrics(editor.state));
    const showCalloutToolbar =
      editor.isActive("callout") && canEditContextNode("callout");
    const showAttachmentToolbar =
      editor.isActive("attachment") && canEditContextNode("attachment");
    const showSnippetRefToolbar =
      editor.isActive("snippetRef") && canEditContextNode("snippetRef");
    const showMathBlockToolbar =
      editor.isActive("mathBlock") && canEditContextNode("mathBlock");
    const showTabToolbar = editor.isActive("tab") && canEditContextNode("tab");
    const showDetailsToolbar =
      editor.isActive("details") && canEditContextNode("details");
    const showColumnsToolbar = inColumns && canEditContextNode("columns");
    const contextual =
      showCalloutToolbar ||
      showAttachmentToolbar ||
      showSnippetRefToolbar ||
      showMathBlockToolbar ||
      showTabToolbar ||
      showDetailsToolbar ||
      showColumnsToolbar;

    const renderContextualToolbar = () => {
      if (!contextual) return null;
      return (
        <>
          {showCalloutToolbar && (
            <div className="kdoc-context-row kdoc-context-row--compact">
              <label className="kdoc-context-select-label">
                提示类型{" "}
                <Select
                  value={editor.getAttributes("callout").kind}
                  onValueChange={(value) =>
                    editor.commands.updateAttributes("callout", {
                      kind: value,
                    })
                  }
                >
                  <SelectTrigger size="sm" aria-label="提示类型">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="info">
                      {uiLabels.callouts.info}
                    </SelectItem>
                    <SelectItem value="tip">{uiLabels.callouts.tip}</SelectItem>
                    <SelectItem value="warning">
                      {uiLabels.callouts.warning}
                    </SelectItem>
                    <SelectItem value="danger">
                      {uiLabels.callouts.danger}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
          )}
          {showAttachmentToolbar && (
            <div className="kdoc-context-row" data-testid="attachment-toolbar">
              <span className="kdoc-context-title">附件 Asset:</span>
              <span className="kdoc-context-code">
                {editor.getAttributes("attachment").assetId}
              </span>
              <IconButton
                icon="download"
                label="下载"
                title="下载素材当前版本字节（P2-T026）"
                onClick={() => {
                  const attrs = editor.getAttributes("attachment");
                  if (typeof attrs.assetId === "string" && attrs.assetId)
                    callbacksRef.current.onDownloadAttachment?.(attrs.assetId);
                }}
              />
              <IconButton
                icon="replace"
                label="更换素材"
                title="重选附件素材（仅改 assetId）"
                onClick={() => {
                  const attrs = editor.getAttributes("attachment");
                  callbacksRef.current.onRequestAsset?.({
                    kind: "attachment",
                    mode: "replace",
                    blockId: typeof attrs.id === "string" ? attrs.id : null,
                    assetId:
                      typeof attrs.assetId === "string"
                        ? attrs.assetId
                        : undefined,
                  });
                }}
              />
              <span className="kdoc-context-hint">
                显示素材最新版本（重开后口径）
              </span>
            </div>
          )}
          {showTabToolbar && (
            <div className="kdoc-context-row" data-testid="tab-toolbar">
              <span className="kdoc-context-title">标签页</span>
              <TabLabelField editor={editor} />
              <Button
                variant="outline"
                size="xs"
                type="button"
                aria-label="追加标签页"
                onClick={() => appendSiblingTab()}
              >
                + 标签页
              </Button>
            </div>
          )}
          {showDetailsToolbar && (
            <div className="kdoc-context-row" data-testid="details-toolbar">
              <span className="kdoc-context-title">折叠块</span>
              <DetailsSummaryField editor={editor} />
            </div>
          )}
          {showColumnsToolbar && <ColumnPopToolbar editor={editor} />}
          {showMathBlockToolbar &&
            (() => {
              const attrs = editor.getAttributes("mathBlock");
              const currentAlign =
                attrs.align === "left" ||
                attrs.align === "center" ||
                attrs.align === "right"
                  ? attrs.align
                  : "center";
              return (
                <div
                  className="kdoc-context-row"
                  data-testid="math-block-toolbar"
                >
                  <span className="kdoc-context-title">LaTeX 公式</span>
                  <div className="kdoc-context-align-group">
                    {(["left", "center", "right"] as const).map((align) => (
                      <Button
                        key={align}
                        type="button"
                        size="icon-xs"
                        variant={currentAlign === align ? "secondary" : "ghost"}
                        aria-pressed={currentAlign === align}
                        aria-label={
                          align === "left"
                            ? "公式左对齐"
                            : align === "center"
                              ? "公式居中"
                              : "公式右对齐"
                        }
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() =>
                          editor.commands.updateAttributes("mathBlock", {
                            align: align === "center" ? null : align,
                          })
                        }
                      >
                        <EditorIcon name={`align-${align}`} size={13} />
                      </Button>
                    ))}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      const id = attrs.id;
                      const page = stageOf(rootRef.current);
                      const el =
                        typeof id === "string" && id && page
                          ? page.querySelector<HTMLElement>(
                              `.tiptap .kdoc-math-block[data-block-id="${id}"]`,
                            )
                          : null;
                      el?.dispatchEvent(new CustomEvent("start-edit-math"));
                    }}
                  >
                    编辑源码
                  </Button>
                  {editor.schema.nodes.inlineMath && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={
                        typeof attrs.latex !== "string" || !attrs.latex.trim()
                      }
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const tr = convertMathBlockToInlineTransaction(
                          editor.state,
                          selectionDeepestBlockPos(editor),
                        );
                        if (tr) {
                          editor.view.dispatch(tr.scrollIntoView());
                          editor.commands.focus();
                        }
                      }}
                    >
                      转为行内
                    </Button>
                  )}
                </div>
              );
            })()}
          {showSnippetRefToolbar && (
            <div className="kdoc-context-row">
              <span className="kdoc-context-title">复用片段:</span>
              <span className="kdoc-context-code">
                {editor.getAttributes("snippetRef").snippetId}
              </span>
              {(() => {
                const snippetId = editor.getAttributes("snippetRef")
                  .snippetId as string | undefined;
                const approved = snippetId
                  ? snippetApproved?.[snippetId]
                  : undefined;
                const current =
                  (editor.getAttributes("snippetRef").revision as
                    number | undefined) ?? 1;
                if (approved && approved.length > 0)
                  return (
                    <label className="kdoc-context-select-label">
                      已批准修订:
                      <Select
                        value={
                          approved.includes(current)
                            ? String(current)
                            : "__missing"
                        }
                        onValueChange={(value) => {
                          const num = parseInt(value, 10);
                          if (Number.isSafeInteger(num) && num >= 1)
                            editor.commands.updateAttributes("snippetRef", {
                              revision: num,
                            });
                        }}
                      >
                        <SelectTrigger size="sm" aria-label="片段修订号">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {!approved.includes(current) && (
                            <SelectItem value="__missing" disabled>
                              #{current} (未批准/不存在)
                            </SelectItem>
                          )}
                          {approved.map((rev) => (
                            <SelectItem key={rev} value={String(rev)}>
                              #{rev}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </label>
                  );
                return (
                  <span className="kdoc-context-hint">
                    修订 #{current}（已批准修订列表不可用）
                  </span>
                );
              })()}
            </div>
          )}
          {canAnnotate &&
            (editor.isActive("callout") ||
              editor.isActive("attachment") ||
              editor.isActive("mathBlock") ||
              editor.isActive("snippetRef")) && (
              <div className="kdoc-context-annotate-slot">
                <IconButton
                  icon="comment"
                  label="添加批注"
                  title="对该块添加整块批注"
                  data-testid="block-toolbar-annotation-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    triggerBlockAnnotation(
                      selectionDeepestBlockPos(editor),
                      "block_toolbar",
                    )
                  }
                />
              </div>
            )}
        </>
      );
    };

    const renderBlockMenu = ({
      kind,
      blockPos,
      menuRef,
      anchor,
      scrollMaxHeight,
      menuFilteredItems,
      onClose,
      onOpenAi,
      onInsertTable,
      onInsertColumns,
    }: BlockMenuRenderParams) => {
      const currentBlock = safeNodeAt(editor.state.doc, blockPos);
      const formattable =
        currentBlock?.type.name === "paragraph" ||
        currentBlock?.type.name === "heading";
      const currentAlign: BlockAlign = blockAlignOf(currentBlock?.attrs.align);
      const currentIndent = normalizeIndent(currentBlock?.attrs.indent);
      const tableControls: TableMenuControls | null = (() => {
        if (kind !== "block") return null;
        if (currentBlock?.type.name !== "table") return null;
        const metrics = tableMetrics(editor.state);
        return {
          headerRow: Boolean(metrics?.headerRow),
          headerCol: Boolean(metrics?.headerCol),
          border: currentTableBorder(editor.state),
          onToggleHeaderRow: () => {
            toggleTableHeaderRow(editor);
          },
          onToggleHeaderColumn: () => {
            toggleTableHeaderColumn(editor);
          },
          onDistributeColumns: () => {
            distributeTableColumnsEvenly(editor, blockPos);
            onClose();
          },
          onSetBorder: (border) => {
            setTableBorder(border)(editor);
          },
          onResetBorder: () => {
            setTableBorder(UNSET_BORDER)(editor);
          },
        };
      })();
      const allowedConvertTargets = allowedConvertTargetsAt(
        editor.state,
        blockPos,
        restriction,
      );
      const isCurrentConvertTarget = (target: BlockConvertTarget) => {
        if (!currentBlock) return true;
        if (
          target === "orderedList" &&
          currentBlock.type.name === "heading" &&
          currentBlock.attrs.numbering === true
        ) {
          return true;
        }
        const [type, level] = target.startsWith("heading-")
          ? (["heading", Number(target.slice(8))] as const)
          : ([target, undefined] as const);
        return (
          currentBlock.type.name === type &&
          (type !== "heading" || currentBlock.attrs.level === level)
        );
      };
      const isToggleConvertTarget = (target: BlockConvertTarget) =>
        target === "orderedList" && currentBlock?.type.name === "heading";
      const blockPerm = resolveBlockPermissionAt(editor.state, blockPos);
      return (
        <BlockHandleMenu
          mode={kind}
          menuRef={menuRef}
          anchor={anchor}
          scrollMaxHeight={scrollMaxHeight}
          insertItems={menuFilteredItems}
          convertible={isConvertibleBlock(currentBlock?.type.name ?? "")}
          allowedConvertTargets={allowedConvertTargets}
          isCurrentConvertTarget={isCurrentConvertTarget}
          isToggleConvertTarget={isToggleConvertTarget}
          formattable={formattable}
          currentAlign={currentAlign}
          currentIndent={currentIndent}
          tableControls={tableControls}
          canMoveUp={canMoveBlockAt(editor.state.doc, blockPos, "up")}
          canMoveDown={canMoveBlockAt(editor.state.doc, blockPos, "down")}
          canEdit={blockPerm.edit}
          canDelete={blockPerm.delete}
          canMove={blockPerm.move}
          canInsertBefore={blockPerm.insertBefore}
          canInsertAfter={blockPerm.insertAfter}
          aiEnabled={
            aiEnabled &&
            (kind === "insert" || supportsBlockAiMenu(currentBlock?.type.name))
          }
          canAnnotate={canAnnotate}
          onOpenAi={() =>
            onOpenAi(
              anchor ? { top: anchor.top, left: anchor.left } : undefined,
            )
          }
          onAnnotateBlock={() => {
            onClose(false);
            triggerBlockAnnotation(blockPos, "block_menu");
          }}
          onClose={onClose}
          onInsert={(insertKind, forceAfter, placement) =>
            insert(insertKind, blockPos, placement ?? forceAfter)
          }
          onInsertTable={onInsertTable}
          onInsertColumns={onInsertColumns}
          onConvert={(target) => convertBlockAtPos(blockPos, target)}
          onAlign={(align) => {
            const tr = setAlign(editor.state, align);
            if (tr) editor.view.dispatch(tr);
            onClose();
          }}
          onIndent={(delta) => {
            const tr = changeIndent(editor.state, delta);
            if (tr) editor.view.dispatch(tr);
          }}
          onCut={() => blockActionAt(blockPos, "cut")}
          onCopy={() => blockActionAt(blockPos, "copy")}
          onDuplicate={() => blockActionAt(blockPos, "duplicate")}
          onMoveUp={() => blockActionAt(blockPos, "up")}
          onMoveDown={() => blockActionAt(blockPos, "down")}
          onCopyLink={() => {
            const bid = currentBlock?.attrs?.id;
            copyBlockLink(typeof bid === "string" ? bid : undefined);
          }}
          onDelete={() => blockActionAt(blockPos, "delete")}
        />
      );
    };

    const renderSelectionBubble = ({
      bubbleRef,
      bubbleAnchor,
      bubbleIdle,
      hoveredMedia,
      onToolbarMouseEnter,
      onToolbarMouseLeave,
      onBlurOutside,
    }: SelectionBubbleRenderParams) => {
      const sel = editor.state.selection;
      const view = bubbleView(sel, {
        editable: !disabled,
        canAnnotate,
      });
      const hoveredMediaNode =
        hoveredMedia != null
          ? safeNodeAt(editor.state.doc, hoveredMedia.pos)
          : null;
      const isHoveredImage =
        hoveredMedia?.kind === "image" &&
        hoveredMediaNode?.type.name === "image" &&
        !view.annotationOnly;
      const isHoveredMermaid =
        hoveredMedia?.kind === "mermaidBlock" &&
        hoveredMediaNode?.type.name === "mermaidBlock" &&
        !view.annotationOnly;
      const isHoveredMedia = isHoveredImage || isHoveredMermaid;
      const bubbleContext = isHoveredImage
        ? "image"
        : isHoveredMermaid
          ? "mermaid"
          : view.context;
      const inlineMarks = isHoveredMedia ? false : view.inlineMarks;
      const targetImagePos = isHoveredImage
        ? hoveredMedia!.pos
        : sel instanceof NodeSelection && sel.node.type.name === "image"
          ? sel.from
          : null;
      const targetImageNode = isHoveredImage
        ? hoveredMediaNode
        : sel instanceof NodeSelection && sel.node.type.name === "image"
          ? sel.node
          : null;
      const targetMermaidPos = isHoveredMermaid
        ? hoveredMedia!.pos
        : sel instanceof NodeSelection && sel.node.type.name === "mermaidBlock"
          ? sel.from
          : null;
      const targetMermaidNode = isHoveredMermaid
        ? hoveredMediaNode
        : sel instanceof NodeSelection && sel.node.type.name === "mermaidBlock"
          ? sel.node
          : null;
      const labels = {
        text: "文本格式",
        table: "表格操作",
        image: "图片操作",
        mermaid: "Mermaid 图表操作",
        attachment: "附件操作",
        annotation: "添加批注",
      } as const;
      const attrsOf = () => {
        const node = isHoveredImage
          ? targetImageNode
          : sel instanceof NodeSelection
            ? sel.node
            : null;
        return {
          id: node?.attrs?.id,
          assetId: node?.attrs?.assetId,
          altText: node?.attrs?.altText,
          align: node?.attrs?.align,
          src: node?.attrs?.src,
        };
      };
      const deleteSelectedBlock = () =>
        blockActionAt(selectionDeepestBlockPos(editor), "delete");
      const textStyleNow = () =>
        editor.getAttributes("textStyle") as {
          color?: unknown;
          fontSize?: unknown;
        };
      const currentTextColor = () => {
        const color = textStyleNow().color;
        return typeof color === "string" ? color : "";
      };
      const currentFontSize = () => {
        const size = textStyleNow().fontSize;
        return typeof size === "number" ? String(size) : "";
      };
      const currentHighlight = () => {
        const attrs = editor.getAttributes("highlight");
        return {
          color: typeof attrs.color === "string" ? attrs.color : highlightColor,
          opacity: isContractOpacity(attrs.opacity) ? attrs.opacity : 100,
        };
      };
      const setHighlight = (hex: string, opacity: number) => {
        editor
          .chain()
          .setMark("highlight", {
            color: hex,
            ...(opacity < 100 ? { opacity } : {}),
          })
          .run();
      };
      const handleApplyTextStyle = (
        patch: {
          color?: string | null;
          fontSize?: number | null;
        },
        options: { focus?: boolean } = {},
      ) => applyTextStyle(editor, patch, options);
      const documentLinkRange = onRequestDocumentLink
        ? documentLinkSelection(editor.state)
        : null;
      const textTools = (
        <>
          {(
            [
              ["bold", "bold", "加粗", "加粗 (Ctrl+B)"],
              ["italic", "italic", "倾斜", "倾斜 (Ctrl+I)"],
              ["underline", "underline", "下划线", "下划线 (Ctrl+U)"],
              ["strike", "strikethrough", "中划线", "中划线"],
              ["code", "code", "行内代码", "行内代码"],
              ["highlight", "highlight", "高亮", "文字高亮"],
            ] as const
          ).map(([mark, icon, label, title]) => (
            <IconButton
              key={mark}
              icon={icon}
              label={label}
              title={title}
              pressed={editor.isActive(mark)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().toggleMark(mark).run()}
            />
          ))}
          {editor.schema.nodes.inlineMath && (
            <IconButton
              icon="sigma"
              label="行内公式"
              title="将选中文字转为行内 LaTeX 公式 (Cmd/Ctrl+Shift+E)"
              data-testid="bubble-inline-math-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => openInlineMathAtSelectionRef.current()}
            />
          )}
          <span className="editor-bubble-sep" />
          <IconButton
            icon="link"
            label="链接"
            title="添加或编辑链接"
            onMouseDown={(e) => e.preventDefault()}
            disabled={
              editor.state.doc.rangeHasMark(
                sel.from,
                sel.to,
                editor.schema.marks.documentLink,
              ) || Boolean(documentLinkRange?.occurrenceId)
            }
            onClick={() => {
              setLinkError("");
              setLinkOpen(true);
            }}
          />
          {documentLinkRange && onRequestDocumentLink && (
            <IconButton
              icon="file-text"
              label={
                documentLinkRange.occurrenceId ? "更换文档链接" : "插入文档链接"
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const request = documentLinkRequest(editor.view);
                if (request) onRequestDocumentLink(request);
              }}
            />
          )}
          {documentLinkRange?.occurrenceId && (
            <IconButton
              icon="unlink"
              label="移除文档链接"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => removeDocumentLink(editor.view)}
            />
          )}
          <span className="editor-bubble-sep" />
          <TextColorControl
            color={currentTextColor()}
            onColor={(hex) =>
              handleApplyTextStyle({ color: hex }, { focus: false })
            }
            highlight={{
              active: editor.isActive("highlight"),
              ...currentHighlight(),
              onColor: setHighlight,
              onOpacity: (opacity) => {
                const current = currentHighlight();
                setHighlight(current.color, opacity);
              },
              onToggle: () => editor.chain().toggleMark("highlight").run(),
              onClear: () => editor.chain().unsetMark("highlight").run(),
            }}
            onOpenChange={setColorPickerOpen}
          />
          <div className="kdoc-bubble-menu-wrap" ref={fontSizeMenuRef}>
            <button
              type="button"
              aria-label="字号"
              aria-haspopup="listbox"
              aria-expanded={fontSizeMenuOpen}
              className="editor-bubble-select"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setFontSizeMenuOpen(!fontSizeMenuOpen)}
            >
              <span>{currentFontSize() || "默认字号"}</span>
              <EditorIcon
                name="chevron-down"
                size={10}
                className="kdoc-ui-select-chevron"
              />
            </button>
            {fontSizeMenuOpen && (
              <div
                role="listbox"
                aria-label="字号"
                className="kdoc-bubble-menu"
                onKeyDown={(e) => {
                  if (e.key === "Escape") setFontSizeMenuOpen(false);
                }}
              >
                {(
                  [
                    { value: "", label: "默认字号" },
                    ...fontSizeOptions.map((size) => ({
                      value: String(size),
                      label: String(size),
                    })),
                  ] as const
                ).map(({ value, label }) => {
                  const active = currentFontSize() === value;
                  return (
                    <Button
                      key={value || "default"}
                      variant="ghost"
                      size="xs"
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`kdoc-bubble-menu-item${active ? " is-active" : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        handleApplyTextStyle({
                          fontSize: value === "" ? null : Number(value),
                        });
                        setFontSizeMenuOpen(false);
                      }}
                    >
                      {label}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
          {editor.isActive("link") && (
            <>
              <span className="editor-bubble-sep" />
              <span
                className="editor-bubble-href"
                data-testid="bubble-link-href"
              >
                {editor.getAttributes("link").href}
              </span>
              <IconButton
                icon="unlink"
                label="移除链接"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().unsetMark("link").run()}
              />
              <IconButton
                icon="copy"
                label="复制链接"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const href = String(editor.getAttributes("link").href ?? "");
                  void navigator.clipboard?.writeText(href).catch(() => {});
                }}
              />
            </>
          )}
          {aiEnabled && (
            <>
              <span className="editor-bubble-sep" />
              <IconButton
                icon="sparkles"
                label="AI 写作与改写"
                title="AI 改写 / 润色 / 扩写 / 精简 / 翻译"
                data-testid="bubble-ai-btn"
                pressed={Boolean(aiSession)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  openAiSession("selection", {
                    coords: {
                      top: bubbleAnchor.bottom + 8,
                      left: bubbleAnchor.left - 220,
                    },
                  })
                }
              />
            </>
          )}
          {canAnnotate && (
            <>
              <span className="editor-bubble-sep" />
              <IconButton
                icon="comment"
                label="批注"
                title="对选中文本添加划词批注"
                data-testid="bubble-annotation-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerSelectionAnnotation("selection_bubble")}
              />
            </>
          )}
        </>
      );
      return (
        <div
          className={`editor-bubble${bubbleIdle ? " is-idle" : ""}`}
          ref={bubbleRef}
          role="toolbar"
          aria-label={labels[bubbleContext]}
          data-bubble-context={bubbleContext}
          data-hover-toolbar={isHoveredMedia ? "true" : undefined}
          data-inline-marks={inlineMarks ? "true" : "false"}
          data-font-menu-open={fontSizeMenuOpen ? "true" : undefined}
          style={{ top: bubbleAnchor?.top ?? 0, left: 0 }}
          onMouseEnter={onToolbarMouseEnter}
          onMouseLeave={onToolbarMouseLeave}
          onPointerDownCapture={(e) => {
            const el = e.currentTarget;
            el.dataset.pointerActive = "true";
            const release = () => {
              window.setTimeout(() => {
                delete el.dataset.pointerActive;
              }, 300);
              window.removeEventListener("pointercancel", release, true);
            };
            window.addEventListener("pointerup", release, {
              capture: true,
              once: true,
            });
            window.addEventListener("pointercancel", release, {
              capture: true,
              once: true,
            });
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              editor.view.focus();
            }
          }}
          onBlur={(e) => onBlurOutside(e.relatedTarget as Node | null)}
        >
          {view.annotationOnly && canAnnotate && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="editor-bubble-comment-btn"
              data-testid="bubble-annotation-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSelectionAnnotation("selection_bubble")}
            >
              <EditorIcon name="comment" size={14} />
              <span>批注</span>
            </Button>
          )}
          {!view.annotationOnly &&
            bubbleContext !== "table" &&
            inlineMarks &&
            textTools}
          {!view.annotationOnly && bubbleContext === "table" && (
            <TablePopToolbar
              editor={editor}
              onDone={() => editor.commands.focus()}
              onPickerOpenChange={setColorPickerOpen}
              canAnnotate={canAnnotate}
              onAnnotateSelection={
                inlineMarks
                  ? () => triggerSelectionAnnotation("table_toolbar")
                  : undefined
              }
            />
          )}
          {!view.annotationOnly &&
            bubbleContext === "image" &&
            (() => {
              const attrs = attrsOf();
              const current = imageAlignOf(attrs.align);
              return (
                <div className="kdoc-image-bubble editor-floating-toolbar">
                  {chromeOptions.imageCrop && (
                    <IconButton
                      icon="crop"
                      label="裁剪"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (attrs.assetId) {
                          setCropTarget({
                            assetId: attrs.assetId,
                            altText: attrs.altText,
                            blockId: String(attrs.id ?? ""),
                          });
                        }
                      }}
                    />
                  )}
                  <IconButton
                    icon="edit"
                    label="编辑描述"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      let dispatched = false;
                      if (targetImagePos !== null) {
                        try {
                          const nodeDOM = editor.view.nodeDOM(
                            targetImagePos,
                          ) as HTMLElement | null;
                          if (nodeDOM) {
                            nodeDOM.dispatchEvent(
                              new CustomEvent("start-edit-caption"),
                            );
                            dispatched = true;
                          }
                        } catch {
                          dispatched = false;
                        }
                      }
                      const page = stageOf(rootRef.current);
                      if (!dispatched && attrs.id && page) {
                        const blockEl = page.querySelector<HTMLElement>(
                          `.tiptap .image-block[data-block-id="${attrs.id}"]`,
                        );
                        blockEl?.dispatchEvent(
                          new CustomEvent("start-edit-caption"),
                        );
                      }
                    }}
                  />
                  <IconButton
                    icon="maximize"
                    label="全屏查看"
                    title="全屏查看图片"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      imageDisplay.current.onPreview?.({
                        assetId: String(attrs.assetId ?? ""),
                        ...(typeof attrs.src === "string"
                          ? { src: attrs.src }
                          : {}),
                        altText:
                          typeof attrs.altText === "string"
                            ? attrs.altText
                            : undefined,
                        blockId: String(attrs.id ?? ""),
                      });
                    }}
                  />
                  <span className="kdoc-toolbar-sep" />
                  <div
                    className="kdoc-image-align-group"
                    data-image-align-group=""
                  >
                    {imageAligns.map((align: ImageAlign) => (
                      <Button
                        key={align}
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onMouseDown={(e) => e.preventDefault()}
                        aria-pressed={current === align}
                        data-image-align={align}
                        title={`图片${imageAlignLabels[align]}`}
                        aria-label={imageAlignLabels[align]}
                        className={`kdoc-image-align-btn${current === align ? " is-active" : ""}`}
                        onClick={() => {
                          if (targetImagePos !== null) {
                            const liveNode = safeNodeAt(
                              editor.state.doc,
                              targetImagePos,
                            );
                            if (liveNode && liveNode.type.name === "image") {
                              editor.view.dispatch(
                                editor.state.tr.setNodeMarkup(
                                  targetImagePos,
                                  undefined,
                                  {
                                    ...liveNode.attrs,
                                    align: imageAlignAttr(align),
                                  },
                                ),
                              );
                              setToolbarVersion((v) => v + 1);
                              return;
                            }
                          }
                          editor.commands.updateAttributes("image", {
                            align: imageAlignAttr(align),
                          });
                        }}
                      >
                        <EditorIcon name={`align-${align}`} size={14} />
                      </Button>
                    ))}
                  </div>
                  <span className="kdoc-toolbar-sep" />
                  <IconButton
                    icon="copy"
                    label="复制链接"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      const page = stageOf(rootRef.current);
                      const imgEl = page?.querySelector<HTMLImageElement>(
                        `.tiptap .image-block[data-block-id="${attrs.id}"] img`,
                      );
                      const url =
                        imgEl?.src ||
                        `${window.location.origin}/assets/${attrs.assetId}`;
                      if (
                        typeof navigator !== "undefined" &&
                        navigator.clipboard?.writeText
                      ) {
                        void navigator.clipboard
                          .writeText(url)
                          .then(() => {
                            setNotice("图片链接已复制到剪贴板");
                            setTimeout(() => setNotice(""), 2500);
                          })
                          .catch(() => {
                            setNotice("当前环境不支持剪贴板写入，请手动复制");
                            setTimeout(() => setNotice(""), 2500);
                          });
                      } else {
                        setNotice("当前环境不支持剪贴板写入，请手动复制");
                        setTimeout(() => setNotice(""), 2500);
                      }
                    }}
                  />
                  <IconButton
                    icon="replace"
                    label="更换素材"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      callbacksRef.current.onRequestAsset?.({
                        kind: "image",
                        mode: "replace",
                        blockId: typeof attrs.id === "string" ? attrs.id : null,
                        assetId:
                          typeof attrs.assetId === "string"
                            ? attrs.assetId
                            : undefined,
                        altText:
                          typeof attrs.altText === "string"
                            ? attrs.altText
                            : undefined,
                      });
                    }}
                  />
                  {canAnnotate && (
                    <IconButton
                      icon="comment"
                      label="添加批注"
                      title="对该图片添加整块批注"
                      data-testid="image-bubble-annotation-btn"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (typeof attrs.id === "string") {
                          triggerBlockAnnotation(attrs.id, "image_bubble");
                        }
                      }}
                    />
                  )}
                  <IconButton
                    icon="trash"
                    label="删除图片"
                    tone="danger"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      targetImagePos !== null
                        ? blockActionAt(targetImagePos, "delete")
                        : deleteSelectedBlock()
                    }
                  />
                </div>
              );
            })()}
          {!view.annotationOnly &&
            bubbleContext === "attachment" &&
            (() => {
              const attrs = attrsOf();
              return (
                <>
                  <span className="editor-bubble-href">
                    附件 · {attrs.assetId}
                  </span>
                  <IconButton
                    icon="download"
                    label="下载"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (typeof attrs.assetId === "string")
                        callbacksRef.current.onDownloadAttachment?.(
                          attrs.assetId,
                        );
                    }}
                  />
                  <IconButton
                    icon="replace"
                    label="更换"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      callbacksRef.current.onRequestAsset?.({
                        kind: "attachment",
                        mode: "replace",
                        blockId: typeof attrs.id === "string" ? attrs.id : null,
                        assetId:
                          typeof attrs.assetId === "string"
                            ? attrs.assetId
                            : undefined,
                      });
                    }}
                  />
                  {canAnnotate && (
                    <IconButton
                      icon="comment"
                      label="添加批注"
                      title="对该附件添加整块批注"
                      data-testid="attachment-bubble-annotation-btn"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (typeof attrs.id === "string") {
                          triggerBlockAnnotation(attrs.id, "attachment_bubble");
                        }
                      }}
                    />
                  )}
                  <IconButton
                    icon="trash"
                    label="删除"
                    tone="danger"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={deleteSelectedBlock}
                  />
                </>
              );
            })()}
          {!view.annotationOnly &&
            bubbleContext === "mermaid" &&
            targetMermaidPos !== null &&
            targetMermaidNode &&
            (() => {
              const attrs = targetMermaidNode.attrs as Record<string, unknown>;
              const currentAlign: ImageAlign = imageAlignOf(attrs.align);
              const resolveLiveCode = () => {
                const id = attrs.id;
                const page = stageOf(rootRef.current);
                let el: HTMLElement | null = null;
                try {
                  const dom = editor.view.nodeDOM(targetMermaidPos);
                  if (dom instanceof HTMLElement) el = dom;
                } catch {
                  el = null;
                }
                if (!el && typeof id === "string" && id && page) {
                  el = page.querySelector<HTMLElement>(
                    `.tiptap .kdoc-mermaid-block[data-block-id="${id}"]`,
                  );
                }
                const panel = el?.querySelector<HTMLElement>(
                  ".kdoc-mermaid-editor-panel",
                );
                const input = el?.querySelector<HTMLTextAreaElement>(
                  ".kdoc-mermaid-source-input",
                );
                if (panel && !panel.hidden && input) {
                  return input.value;
                }
                const liveNode = safeNodeAt(editor.state.doc, targetMermaidPos);
                if (
                  liveNode?.type.name === "mermaidBlock" &&
                  typeof liveNode.attrs?.code === "string"
                ) {
                  return liveNode.attrs.code;
                }
                return typeof attrs.code === "string" ? attrs.code : "";
              };
              const liveCode = resolveLiveCode();
              return (
                <div
                  className="kdoc-mermaid-bubble editor-floating-toolbar"
                  data-testid="mermaid-block-toolbar"
                >
                  <IconButton
                    icon="edit"
                    label="编辑源码"
                    title="编辑 Mermaid 源码"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      let el: HTMLElement | null = null;
                      try {
                        const dom = editor.view.nodeDOM(targetMermaidPos);
                        if (dom instanceof HTMLElement) el = dom;
                      } catch {
                        el = null;
                      }
                      if (!el) {
                        const id = attrs.id;
                        const page = stageOf(rootRef.current);
                        el =
                          typeof id === "string" && id && page
                            ? page.querySelector<HTMLElement>(
                                `.tiptap .kdoc-mermaid-block[data-block-id="${id}"]`,
                              )
                            : null;
                      }
                      el?.dispatchEvent(new CustomEvent("start-edit-mermaid"));
                    }}
                  />
                  {chromeOptions.imageLightbox && (
                    <IconButton
                      icon="maximize"
                      label="全屏查看"
                      title="全屏查看 Mermaid 图表"
                      data-testid="mermaid-fullscreen-btn"
                      disabled={!liveCode.trim()}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const code = resolveLiveCode();
                        if (!code.trim()) return;
                        setLightbox({
                          assetId: "",
                          blockId: String(attrs.id ?? ""),
                          altText: detectMermaidDiagramType(code).labelZh,
                          mermaidCode: code,
                          caliberLabel: "Mermaid 图表",
                        });
                      }}
                    />
                  )}
                  <span className="kdoc-toolbar-sep" />
                  <div
                    className="kdoc-image-align-group"
                    data-mermaid-align-group=""
                  >
                    {imageAligns.map((align: ImageAlign) => (
                      <Button
                        key={align}
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onMouseDown={(e) => e.preventDefault()}
                        aria-pressed={currentAlign === align}
                        data-mermaid-align={align}
                        title={
                          align === "left"
                            ? "图表左对齐"
                            : align === "center"
                              ? "图表居中"
                              : "图表右对齐"
                        }
                        aria-label={
                          align === "left"
                            ? "图表左对齐"
                            : align === "center"
                              ? "图表居中"
                              : "图表右对齐"
                        }
                        className={`kdoc-image-align-btn${currentAlign === align ? " is-active" : ""}`}
                        onClick={() => {
                          const liveNode = safeNodeAt(
                            editor.state.doc,
                            targetMermaidPos,
                          );
                          if (
                            !liveNode ||
                            liveNode.type.name !== "mermaidBlock"
                          ) {
                            return;
                          }
                          editor.view.dispatch(
                            editor.state.tr.setNodeMarkup(
                              targetMermaidPos,
                              undefined,
                              {
                                ...liveNode.attrs,
                                align: align === "center" ? null : align,
                              },
                            ),
                          );
                          setToolbarVersion((v) => v + 1);
                        }}
                      >
                        <EditorIcon name={`align-${align}`} size={14} />
                      </Button>
                    ))}
                  </div>
                  <span className="kdoc-toolbar-sep" />
                  <IconButton
                    icon="code-block"
                    label="转为代码块"
                    title="转为代码块"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      convertBlockAtPos(targetMermaidPos, "codeBlock")
                    }
                  />
                  {canAnnotate && (
                    <IconButton
                      icon="comment"
                      label="添加批注"
                      title="对该图表添加整块批注"
                      data-testid="mermaid-bubble-annotation-btn"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() =>
                        triggerBlockAnnotation(
                          targetMermaidPos,
                          "block_toolbar",
                        )
                      }
                    />
                  )}
                  <IconButton
                    icon="trash"
                    label="删除图表"
                    tone="danger"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => blockActionAt(targetMermaidPos, "delete")}
                  />
                </div>
              );
            })()}
        </div>
      );
    };

    const classicHostCapabilities: ClassicHostCapabilities = {
      hasImageUpload: Boolean(effectiveUploadImage) && !onRequestAsset,
      hasImagePicker: Boolean(onRequestAsset),
      hasImageUrl: effectiveImageSourceMode === "external-allowed",
      hasAttachmentPicker: Boolean(onRequestAsset),
      hasDrawingEditor: Boolean(
        effectivePreviewHostRef.current?.drawings?.openDrawingEditor,
      ),
      hasSnippetPicker: Boolean(onRequestSnippetRef),
      hasDocumentRefPicker: Boolean(onRequestDocumentRef),
      hasDocumentLinkPicker: Boolean(onRequestDocumentLink),
    };

    const hint =
      emptyHint ??
      (locale?.toLowerCase().startsWith("en")
        ? isClassic
          ? "Start writing…"
          : "Start writing, or type “/” to insert content…"
        : isClassic
          ? classicEmptyHint
          : defaultEmptyHint);
    const bodyStyle = {
      "--kdoc-empty-hint": JSON.stringify(hint),
    } as CSSProperties | undefined;

    const rootClassName = [
      "kdoc-editor-shell",
      isClassic ? "kdoc-editor-shell--classic" : "kdoc-editor-shell--block",
      className,
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <KdocEditorPortalContext.Provider value={portalContainer}>
        <KdocEditorThemeContext.Provider value={theme}>
          <KdocEditorIsolateThemeContext.Provider value={isolateTheme}>
            <div
              className={rootClassName}
              ref={setRootNode}
              data-kdoc-editor=""
              data-kdoc-editor-theme={theme}
              data-kdoc-editor-isolate-theme={isolateTheme ? "" : undefined}
              data-variant={variant}
              data-has-rail={hasRail ? "true" : "false"}
              data-preset={isClassic ? preset : undefined}
              data-editor-mode={mode}
              data-can-annotate={canAnnotate ? "true" : undefined}
              onKeyDownCapture={(event) => {
                const ignored = matchIgnoredShortcut(
                  event.nativeEvent,
                  ignoredShortcutsRef.current,
                );
                if (ignored) {
                  dispatchHostShortcutOnce(
                    ignored,
                    event.nativeEvent,
                    onHostShortcutRef.current,
                  );
                }
              }}
            >
              {isClassic && (
                <ClassicEditorShell
                  editor={editor}
                  preset={preset}
                  stickyHeader={stickyHeader}
                  mode={mode}
                  editable={editable}
                  ignoredShortcuts={ignoredShortcuts}
                  onHostShortcut={onHostShortcut}
                  restriction={restriction}
                  insertKinds={insertKinds}
                  capabilities={classicHostCapabilities}
                  toolbarVersion={toolbarVersion}
                  toolbarWidth={toolbarWidth}
                  imageCropEnabled={chromeOptions.imageCrop}
                  canAnnotate={canAnnotate}
                  aiEnabled={aiEnabled}
                  onInsertKind={(kind) => insert(kind)}
                  onInsertTable={(rows, cols) => {
                    const targetPos = insertAnchorPos(null);
                    insertBlockAt(
                      targetPos,
                      createTableContent(
                        rows,
                        cols,
                        computeInitialTableColumnWidths(
                          cols,
                          availableTableWidthOf(editor, targetPos),
                        ),
                      ),
                      false,
                    );
                  }}
                  onOpenLinkDialog={() => {
                    setLinkError("");
                    setLinkOpen(true);
                  }}
                  onInsertInlineMath={() =>
                    openInlineMathAtSelectionRef.current()
                  }
                  onImageAction={(actionMode) => {
                    if (actionMode === "upload") insert("image-upload");
                    else if (actionMode === "url") {
                      closeAllShellOverlays(false);
                      pendingInsertAnchor.current = null;
                      pendingInsertPlacement.current = false;
                      setExternalImageError("");
                      setExternalImageDialogOpen(true);
                    } else insert("image");
                  }}
                  onImageCrop={(target) => setCropTarget(target)}
                  onImageEditCaption={(blockId) => {
                    const page = stageOf(rootRef.current);
                    const blockEl = page?.querySelector<HTMLElement>(
                      `.tiptap .image-block[data-block-id="${blockId}"]`,
                    );
                    blockEl?.dispatchEvent(
                      new CustomEvent("start-edit-caption"),
                    );
                  }}
                  onAnnotateBlock={(blockId) =>
                    triggerBlockAnnotation(blockId, "image_bubble")
                  }
                  onAnnotate={() => {
                    if (!editor.state.selection.empty) {
                      triggerSelectionAnnotation("selection_bubble");
                    } else {
                      triggerBlockAnnotation(
                        selectionDeepestBlockPos(editor),
                        "block_toolbar",
                      );
                    }
                  }}
                  onOpenAi={(triggerEl) => {
                    const blockPos = selectionDeepestBlockPos(editor);
                    const blockNode = safeNodeAt(editor.state.doc, blockPos);
                    const triggerMode: AiTriggerMode = !editor.state.selection
                      .empty
                      ? "selection"
                      : supportsBlockAiMenu(blockNode?.type.name)
                        ? "block"
                        : "insert";
                    const stage = stageOf(rootRef.current);
                    let coords: { top: number; left: number } | undefined;
                    if (triggerEl && stage) {
                      const stageRect = stage.getBoundingClientRect();
                      const btnRect = triggerEl.getBoundingClientRect();
                      coords = {
                        top: Math.max(8, btnRect.bottom - stageRect.top + 8),
                        left: Math.max(8, btnRect.left - stageRect.left - 200),
                      };
                    }
                    openAiSession(triggerMode, { blockPos, coords });
                  }}
                  showImageContextBar={!chromeOptions.selectionBubble}
                  showTableContextBar={!chromeOptions.tableGuide}
                  renderContextualContent={
                    chromeOptions.blockToolbar
                      ? undefined
                      : renderContextualToolbar
                  }
                />
              )}
              {mountBlockShell && (
                <BlockEditorShell
                  editor={editor}
                  rootRef={rootRef}
                  disabled={disabled}
                  editable={editable}
                  preview={preview}
                  canAnnotate={canAnnotate}
                  aiEnabled={aiEnabled}
                  restriction={restriction}
                  menuItems={menuItems}
                  chrome={{
                    blockRail: chromeOptions.blockRail,
                    blockMenu: chromeOptions.blockMenu,
                    blockToolbar: chromeOptions.blockToolbar,
                    tableGuide: chromeOptions.tableGuide,
                    slashMenu: chromeOptions.slashMenu,
                    selectionBubble:
                      chromeOptions.selectionBubble ||
                      viewerClassicAnnotationBubble,
                    drag: chromeOptions.drag,
                  }}
                  bubbleFocusHold={
                    linkOpen ||
                    colorPickerOpen ||
                    fontSizeMenuOpen ||
                    Boolean(aiSession)
                  }
                  hasDocumentLinkRequest={Boolean(onRequestDocumentLink)}
                  contextual={contextual}
                  onInsertKind={insert}
                  onInsertBlockAt={insertBlockAt}
                  onOpenInlineMathAtSelection={() =>
                    openInlineMathAtSelectionRef.current()
                  }
                  onOpenAiFromSlash={(blockPos, coords) =>
                    openAiSession("insert", { blockPos, coords })
                  }
                  onOpenAiFromMenu={(menuMode, blockPos, coords) =>
                    openAiSession(menuMode, { blockPos, coords })
                  }
                  onCopyBlockLink={copyBlockLink}
                  availableTableWidth={(anchorPos) =>
                    availableTableWidthOf(editor, anchorPos)
                  }
                  renderContextualToolbar={renderContextualToolbar}
                  renderBlockMenu={renderBlockMenu}
                  renderSelectionBubble={renderSelectionBubble}
                  keyHandlerRef={blockShellKeyHandlerRef}
                  closeOverlaysRef={blockShellCloseOverlaysRef}
                  openTablePickerRef={blockShellOpenTablePickerRef}
                  openColumnsPickerRef={blockShellOpenColumnsPickerRef}
                />
              )}
              {blockLinkCopied && !disabled && (
                <div
                  role="status"
                  data-testid="block-link-copied"
                  className="block-link-toast"
                >
                  已复制块链接 · 打开链接将定位并高亮该块
                </div>
              )}
              {uploads.length > 0 && chromeOptions.uploadOverlay && (
                <div
                  className="editor-upload-cards"
                  role="status"
                  aria-label="图片上传进度"
                  data-testid="editor-uploads"
                >
                  {uploads.map((upload) => (
                    <div
                      key={upload.id}
                      className="editor-upload-card"
                      data-upload-status={upload.status}
                    >
                      <span className="editor-upload-name">{upload.name}</span>
                      {upload.status === "uploading" ? (
                        <span className="editor-upload-state">上传中…</span>
                      ) : (
                        <>
                          <span
                            className="editor-upload-error"
                            data-testid="upload-error"
                          >
                            {upload.error}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`移除失败记录 ${upload.name}`}
                            onClick={() =>
                              setUploads((prev) =>
                                prev.filter((u) => u.id !== upload.id),
                              )
                            }
                          >
                            <EditorIcon name="x" size={12} />
                          </Button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {notice && (
                <div role="status" className="kdoc-editor-notice">
                  {notice}
                </div>
              )}
              {aiSession && aiEnabled && aiAssistant && (
                <AiAuthoringPanel
                  assistant={aiAssistant}
                  anchor={aiSession.anchor}
                  restriction={restriction}
                  initialAction={aiSession.initialAction}
                  styleAnchor={aiSession.styleAnchor}
                  onLiveStreamChange={(live) => {
                    const applyLiveStream = (
                      next: { text: string; streaming: boolean } | null,
                    ) => {
                      setAiLiveStream(
                        editor,
                        next
                          ? {
                              anchor: aiSession.anchor,
                              text: next.text,
                              streaming: next.streaming,
                            }
                          : null,
                      );
                      if (
                        next?.streaming &&
                        !editor.isDestroyed &&
                        editor.view
                      ) {
                        const caret =
                          editor.view.dom.querySelector<HTMLElement>(
                            '[data-testid="kdoc-ai-live-stream"] .kdoc-ai-stream-caret',
                          );
                        if (caret) {
                          const rect = caret.getBoundingClientRect();
                          const container = findScrollParent(rootRef.current);
                          const viewBottom = container
                            ? container.getBoundingClientRect().bottom
                            : window.innerHeight;
                          if (rect.bottom > viewBottom - 24) {
                            caret.scrollIntoView({ block: "nearest" });
                          }
                        }
                      }
                    };
                    if (!live) {
                      // Final clear is never delayed; pending frames are dropped.
                      aiLiveStreamPendingRef.current = null;
                      if (aiLiveStreamRafRef.current) {
                        window.cancelAnimationFrame(aiLiveStreamRafRef.current);
                        aiLiveStreamRafRef.current = 0;
                      }
                      applyLiveStream(null);
                      return;
                    }
                    aiLiveStreamPendingRef.current = live;
                    if (aiLiveStreamRafRef.current) return;
                    aiLiveStreamRafRef.current = window.requestAnimationFrame(
                      () => {
                        aiLiveStreamRafRef.current = 0;
                        const pending = aiLiveStreamPendingRef.current;
                        aiLiveStreamPendingRef.current = null;
                        if (!pending || editor.isDestroyed) return;
                        applyLiveStream(pending);
                      },
                    );
                  }}
                  onApply={(kdocPreview, applyMode: AiApplyMode, meta) => {
                    const applied = applyAiPreviewToEditor(
                      editor,
                      aiSession.anchor,
                      kdocPreview,
                      applyMode,
                    );
                    if (applied) {
                      if (
                        aiSession.anchor.mode === "insert" &&
                        meta?.contextMeta?.knowledgeRequested &&
                        !meta.contextMeta.knowledgeAvailable
                      ) {
                        setNotice(
                          "项目知识库检索暂不可用，本次已基于当前文档上下文实时写入正文。",
                        );
                      }
                      closeAiSession(true);
                    }
                  }}
                  onClose={() => closeAiSession(false)}
                />
              )}
              <div
                className={
                  isClassic ? "editor-body kdoc-classic-canvas" : "editor-body"
                }
                data-empty={editor.isEmpty ? "true" : undefined}
                style={bodyStyle}
                onClickCapture={previewNavigate}
              >
                <EditorContent editor={editor} />
              </div>
              {linkPreview && (
                <LinkPreviewPopover
                  trigger={linkPreview.trigger}
                  documentId={linkPreview.documentId}
                  blockId={linkPreview.blockId}
                  occurrenceId={linkPreview.occurrenceId}
                  host={effectivePreviewHostRef}
                  editor={editor}
                  editable={!disabled}
                  onRequestDocumentLink={onRequestDocumentLink}
                  onClose={() => setLinkPreview(null)}
                />
              )}
              {chromeOptions.toc && (
                <DocumentToc
                  editor={editor}
                  stageElement={stageEl}
                  items={tocItems}
                />
              )}
              {!disabled && (
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="editor-hidden-file-input"
                  aria-hidden="true"
                  tabIndex={-1}
                  onChange={(e) => {
                    const files = e.target.files;
                    if (files && files.length > 0) {
                      const anchor = pendingInsertAnchor.current;
                      const placement = pendingInsertPlacement.current;
                      pendingInsertAnchor.current = null;
                      pendingInsertPlacement.current = false;
                      void runImageUploads(
                        Array.from(files),
                        anchor,
                        placement,
                      );
                    }
                    e.target.value = "";
                  }}
                />
              )}
              {externalImageDialogOpen && (
                <EditorDialog
                  title="插入外部图片"
                  size="sm"
                  flushBody
                  onClose={() => {
                    setExternalImageError("");
                    setExternalImageDialogOpen(false);
                  }}
                >
                  <form
                    className="kdoc-link-dialog-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const formData = new FormData(e.currentTarget);
                      const rawSrc = String(formData.get("src") ?? "").trim();
                      const altText = String(
                        formData.get("altText") ?? "",
                      ).trim();
                      const safeSrc = isSafeRenderImageSrc(rawSrc, {
                        allowRelative: true,
                        ...imageSrcPolicyRef.current,
                      });
                      if (!safeSrc) {
                        setExternalImageError(
                          "请输入合法的 https://、http://、相对路径或 data:image/* 地址",
                        );
                        return;
                      }
                      const anchor = pendingInsertAnchor.current;
                      const placement = pendingInsertPlacement.current;
                      pendingInsertAnchor.current = null;
                      pendingInsertPlacement.current = false;
                      insertExternalImageAt(
                        safeSrc,
                        altText || undefined,
                        anchor,
                        undefined,
                        placement,
                      );
                      setExternalImageError("");
                      setExternalImageDialogOpen(false);
                    }}
                  >
                    <DialogBody>
                      <div className="kdoc-dialog-field-group">
                        <div className="kdoc-dialog-field">
                          <Label htmlFor="kdoc-insert-image-src">
                            图片地址
                          </Label>
                          <Input
                            id="kdoc-insert-image-src"
                            name="src"
                            autoFocus
                            required
                            placeholder="https://example.com/image.png"
                            aria-invalid={
                              Boolean(externalImageError) || undefined
                            }
                            onChange={() => {
                              if (externalImageError) setExternalImageError("");
                            }}
                          />
                        </div>
                        <div className="kdoc-dialog-field">
                          <Label htmlFor="kdoc-insert-image-alt">
                            替代文本 (Alt，可选)
                          </Label>
                          <Input
                            id="kdoc-insert-image-alt"
                            name="altText"
                            placeholder="描述图片内容"
                          />
                        </div>
                        {externalImageError && (
                          <p role="alert" className="kdoc-dialog-error">
                            {externalImageError}
                          </p>
                        )}
                      </div>
                    </DialogBody>
                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setExternalImageError("");
                          setExternalImageDialogOpen(false);
                        }}
                      >
                        取消
                      </Button>
                      <Button type="submit">插入图片</Button>
                    </DialogFooter>
                  </form>
                </EditorDialog>
              )}
              {linkOpen &&
                (() => {
                  const currentHref = String(
                    editor.getAttributes("link").href ?? "",
                  );
                  const linkHeadings = extractDocumentToc(
                    editor.state.doc,
                  ).filter(
                    (item): item is DocumentTocItem & { blockId: string } =>
                      Boolean(item.blockId),
                  );
                  return (
                    <EditorDialog
                      title="插入链接"
                      size="sm"
                      flushBody
                      onClose={() => {
                        setLinkError("");
                        setLinkOpen(false);
                      }}
                    >
                      <form
                        className="kdoc-link-dialog-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const href = String(
                            new FormData(e.currentTarget).get("href"),
                          ).trim();
                          if (
                            /^(https?:\/\/[^\s<>"\\]+|mailto:[^\s<>"\\]+|#[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.test(
                              href,
                            )
                          ) {
                            editor
                              .chain()
                              .focus()
                              .setMark("link", { href })
                              .run();
                            setLinkError("");
                            setLinkOpen(false);
                          } else {
                            setLinkError(
                              "链接仅支持 http、https、mailto 与块锚点",
                            );
                          }
                        }}
                      >
                        <DialogBody>
                          <div className="kdoc-dialog-field-group">
                            <div className="kdoc-dialog-field">
                              <Label htmlFor="kdoc-insert-link-href">
                                链接地址
                              </Label>
                              <Input
                                id="kdoc-insert-link-href"
                                name="href"
                                autoFocus
                                required
                                defaultValue={currentHref}
                                placeholder="https://example.com"
                                aria-invalid={Boolean(linkError) || undefined}
                                onChange={() => {
                                  if (linkError) setLinkError("");
                                }}
                              />
                              {linkError ? (
                                <p role="alert" className="kdoc-dialog-error">
                                  {linkError}
                                </p>
                              ) : (
                                <p className="kdoc-link-dialog-hint">
                                  {linkHeadings.length > 0
                                    ? "输入外部网页（http/https）、邮件地址（mailto:），或直接点击下方本页章节。"
                                    : "输入外部网页（http/https）或邮件地址（mailto:）。"}
                                </p>
                              )}
                            </div>
                            {linkHeadings.length > 0 && (
                              <div className="kdoc-link-headings-section">
                                <div className="kdoc-link-headings-title">
                                  本页章节（点击直接链接）
                                </div>
                                <div className="kdoc-link-headings-list">
                                  {linkHeadings.map((item) => {
                                    const active =
                                      currentHref === `#${item.blockId}`;
                                    return (
                                      <Button
                                        key={item.id}
                                        type="button"
                                        variant={active ? "secondary" : "ghost"}
                                        size="sm"
                                        className="kdoc-link-heading-item"
                                        style={{
                                          paddingInlineStart:
                                            8 + item.depth * 12,
                                        }}
                                        onClick={() => {
                                          editor
                                            .chain()
                                            .focus()
                                            .setMark("link", {
                                              href: `#${item.blockId}`,
                                            })
                                            .run();
                                          setLinkError("");
                                          setLinkOpen(false);
                                        }}
                                      >
                                        <span className="kdoc-link-heading-text">
                                          {item.text}
                                        </span>
                                      </Button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        </DialogBody>
                        <DialogFooter>
                          {currentHref && (
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => {
                                editor.chain().focus().unsetMark("link").run();
                                setLinkError("");
                                setLinkOpen(false);
                              }}
                            >
                              移除链接
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              setLinkError("");
                              setLinkOpen(false);
                            }}
                          >
                            取消
                          </Button>
                          <Button type="submit">确认链接</Button>
                        </DialogFooter>
                      </form>
                    </EditorDialog>
                  );
                })()}
              {lightbox && chromeOptions.imageLightbox && (
                <ImageLightbox
                  target={lightbox}
                  imageDisplay={imageDisplay}
                  onClose={() => setLightbox(null)}
                />
              )}
              {cropTarget && chromeOptions.imageCrop && (
                <ImageCropModal
                  target={cropTarget}
                  imageDisplay={imageDisplay}
                  onClose={() => setCropTarget(null)}
                  onCropComplete={(dataUrl) => {
                    void (async () => {
                      try {
                        if (!uploadRef.current)
                          throw new Error("未配置图片上传");
                        const res = await fetch(dataUrl);
                        const blob = await res.blob();
                        const file = new File([blob], "cropped-image.png", {
                          type: "image/png",
                        });
                        const uploaded = (await uploadRef.current(file)) as {
                          assetId?: string;
                          assetVersion?: number;
                          src?: string;
                        };
                        const keepScroll = keepBlockInPlaceAfterReplace(
                          cropTarget.blockId,
                        );
                        let targetPos: number | null = null;
                        let targetAttrs: Record<string, unknown> | null = null;
                        editor.state.doc.descendants((node, pos) => {
                          if (
                            node.type.name === "image" &&
                            node.attrs?.id === cropTarget.blockId
                          ) {
                            targetPos = pos;
                            targetAttrs = node.attrs as Record<string, unknown>;
                            return false;
                          }
                          return true;
                        });
                        const patchAttrs = uploaded.assetId
                          ? { assetId: uploaded.assetId }
                          : uploaded.src
                            ? { src: uploaded.src, assetId: undefined }
                            : null;
                        if (!patchAttrs)
                          throw new Error("图片裁剪上传缺少标识");
                        if (targetPos !== null && targetAttrs) {
                          const nextAttrs: Record<string, unknown> = {
                            ...(targetAttrs as Record<string, unknown>),
                            ...patchAttrs,
                          };
                          delete nextAttrs.width;
                          delete nextAttrs.height;
                          const tr = editor.state.tr.setNodeMarkup(
                            targetPos,
                            undefined,
                            nextAttrs,
                          );
                          try {
                            tr.setSelection(
                              NodeSelection.create(tr.doc, targetPos),
                            );
                          } catch {
                            /* ignore */
                          }
                          editor.view.dispatch(tr);
                        } else {
                          editor.commands.updateAttributes("image", {
                            ...patchAttrs,
                            width: null,
                            height: null,
                          });
                        }
                        if (uploaded.assetId) {
                          imageDisplay.current.record.pin(
                            cropTarget.blockId,
                            uploaded.assetId,
                            uploaded.assetVersion ?? 1,
                          );
                        }
                        keepScroll();
                        setNotice("图片裁剪完成并已更新");
                        setTimeout(() => setNotice(""), 2500);
                      } catch {
                        setNotice("图片裁剪应用失败");
                      }
                    })();
                  }}
                />
              )}
              {portalEntries.map((entry) => {
                const renderer =
                  entry.slot === "header"
                    ? renderBlockHeaderRef.current
                    : renderBlockFooterRef.current;
                if (!renderer) return null;
                return createPortal(
                  renderer(entry.ctx),
                  entry.container,
                  entry.key,
                );
              })}
            </div>
          </KdocEditorIsolateThemeContext.Provider>
        </KdocEditorThemeContext.Provider>
      </KdocEditorPortalContext.Provider>
    );
  },
);

function contextualStateKey(editor: Editor): string {
  const parts: string[] = [];
  if (editor.isActive("callout"))
    parts.push(`callout:${String(editor.getAttributes("callout").kind ?? "")}`);
  if (editor.isActive("attachment"))
    parts.push(
      `attachment:${String(editor.getAttributes("attachment").assetId ?? "")}`,
    );
  if (editor.isActive("snippetRef")) {
    const attrs = editor.getAttributes("snippetRef");
    parts.push(
      `snippetRef:${String(attrs.snippetId ?? "")}:${String(attrs.revision ?? "")}`,
    );
  }
  if (editor.isActive("mathBlock")) {
    const attrs = editor.getAttributes("mathBlock");
    parts.push(
      `mathBlock:${String(attrs.id ?? "")}:${String(attrs.align ?? "")}`,
    );
  }
  if (editor.isActive("tab")) {
    const attrs = editor.getAttributes("tab");
    parts.push(`tab:${String(attrs.id ?? "")}:${String(attrs.label ?? "")}`);
  }
  if (editor.isActive("details")) {
    const attrs = editor.getAttributes("details");
    parts.push(
      `details:${String(attrs.id ?? "")}:${String(attrs.summary ?? "")}`,
    );
  }
  const colsCtx = columnsMetrics(editor.state);
  if (colsCtx) {
    parts.push(
      `columns:${colsCtx.columnsPos}:${colsCtx.columnIndex}:${colsCtx.columnCount}:${colsCtx.widths.map((w) => w ?? "eq").join(",")}:${colsCtx.gap ?? "def"}`,
    );
  }
  return parts.join("|");
}

function BlockAttrTextField({
  editor,
  nodeName,
  attrName,
  ariaLabel,
  placeholder,
  maxLength = 80,
  className = "kdoc-attr-input",
}: {
  editor: Editor;
  nodeName: string;
  attrName: string;
  ariaLabel: string;
  placeholder?: string;
  maxLength?: number;
  className?: string;
}) {
  const attrs = editor.getAttributes(nodeName);
  const nodeId = typeof attrs.id === "string" ? attrs.id : "";
  const current = typeof attrs[attrName] === "string" ? attrs[attrName] : "";
  const [value, setValue] = useState(current);
  useEffect(() => {
    setValue(current);
  }, [nodeId, current]);
  const commit = () => {
    const next = value.trim();
    if (!next) {
      setValue(current);
      return;
    }
    if (next !== current)
      editor.commands.updateAttributes(nodeName, { [attrName]: next });
  };
  return (
    <Input
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      maxLength={maxLength}
      onChange={(event) => setValue(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        commit();
        event.currentTarget.blur();
      }}
      className={className}
    />
  );
}

function TabLabelField({ editor }: { editor: Editor }) {
  return (
    <BlockAttrTextField
      editor={editor}
      nodeName="tab"
      attrName="label"
      ariaLabel="标签页名称"
      maxLength={80}
      className="kdoc-attr-input"
    />
  );
}

function DetailsSummaryField({ editor }: { editor: Editor }) {
  return (
    <BlockAttrTextField
      editor={editor}
      nodeName="details"
      attrName="summary"
      ariaLabel="折叠块标题"
      placeholder="输入折叠块标题"
      maxLength={120}
      className="kdoc-attr-input--wide"
    />
  );
}
