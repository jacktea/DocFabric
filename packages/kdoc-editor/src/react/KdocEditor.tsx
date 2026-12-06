import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { EditorContent } from "@tiptap/react";
import { Button } from "@docfabric/ui/components/button";
import { DialogBody, DialogFooter } from "@docfabric/ui/components/dialog";
import { Input } from "@docfabric/ui/components/input";
import { Label } from "@docfabric/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import type { Editor, JSONContent } from "@tiptap/core";
import {
  KDOC_ZH_LABELS,
  kdocUiLabels,
  type KdocUiLabels,
} from "@docfabric/kdoc-renderer";
import type { KDocDocument } from "@docfabric/kdoc-tiptap";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { closeHistory, undo, redo } from "@tiptap/pm/history";
import { shortId } from "../core/shortId.ts";
import {
  allowedConvertTargetsAt,
  applyAiPreviewToEditor,
  collapseAiSelection,
  applyInlineMathTransaction,
  applyWholeDocumentKdocToEditor,
  blockAlignOf,
  blockContent,
  blockHighlightKey,
  blockPosAtY,
  bubbleView,
  canInsertBlockKindAt,
  canMoveBlockAt,
  captureAiAnchor,
  changeIndent,
  computeFloatingMenuPlacement,
  computeInitialTableColumnWidths,
  computeScrollIntoViewTop,
  contentForEditor,
  convertMathBlockToInlineTransaction,
  copyBlockToClipboard,
  createTableContent,
  currentTableBorder,
  deleteBlockTransaction,
  describeUploadFailure,
  distributeTableColumnsEvenly,
  duplicateBlockTransaction,
  EDITOR_VISIBILITY_SYNC_EVENT,
  editorJSON,
  EXTERNAL_IMAGE_IMPORT_CONCURRENCY,
  extractAnnotationAnchorFromSelection,
  extractBlockAnnotationAnchor,
  extractDataUriImageFile,
  extractDocumentToc,
  extractDocumentTocFromJson,
  filterInsertItemsForPos,
  filterSlashItems,
  fontSizeOptions,
  getAnnotationHighlightState,
  getImageImportSlotPos,
  HANDLE_SIZE,
  highlightColor,
  imageAlignAttr,
  imageAlignLabels,
  imageAlignOf,
  imageAligns,
  imageImportPluginKey,
  insertKdocBlock,
  insertKinds as coreInsertKinds,
  isBasicEditableBlockType,
  isCellSelection,
  isContractOpacity,
  isConvertibleBlock,
  isDomNodeVisibleInEditor,
  measureBlock,
  measureContainerBlock,
  measureNestedSubBlock,
  moveBlockTransaction,
  moveSlashIndex,
  nestedSubBlockPosAtPoint,
  newBlockId,
  normalizeIndent,
  openInlineMathCreationPopover,
  planBlockConvert,
  planSnippetCopyInsertTransaction,
  planSnippetDetachTransaction,
  resolveDefaultInsertWidth,
  resolveImageInsertPos,
  resolvedAnnotationSignature,
  safeNodeAt,
  sameBlock,
  sameNestedBlock,
  sameNestedBlockList,
  scrollToAnnotationInEditor,
  selectOrConvertInlineMath,
  selectionAncestorContainerPositions,
  selectionBlockPos,
  selectionDeepestBlockPos,
  selectionSubBlockPos,
  setAiAnchorHighlight,
  setAiLiveStream,
  setAnnotationHighlightState,
  setDocumentLiveStream,
  setInsertAnchorHighlight,
  setAlign,
  setTableBorder,
  shouldOpenSlashOnKey,
  slashContextAtCursor,
  slashInsertTarget,
  supportsBlockAiMenu,
  syncCalloutTitlesInRoot,
  revealTabSection,
  tableMetrics,
  tableScrollTabIndexKey,
  toggleTableHeaderColumn,
  toggleTableHeaderRow,
  tocItemsEqual,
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
  type BlockBox,
  type BlockConvertTarget,
  type BlockInsertPlacement,
  type CapturedAiAnchor,
  type DocumentTocItem,
  type EditorBlockRestriction,
  type FloatingViewportBounds,
  type ImageAlign,
  type ImageAssetSizeHint,
  type ImageDisplayRef,
  type InlineHighlightTarget,
  type KdocAiAction,
  type KdocEditorAiAssistant,
  type KdocPreviewHostRef,
  type NestedBlockBox,
  type PastedExternalImage,
  type ResolvedAnnotationAnchor,
  type SnippetCopyResult,
} from "../core/index.ts";
import { AiAuthoringPanel } from "./chrome/AiAuthoringPanel.tsx";
import {
  NestedBlockHandles,
  type HandleLayer,
} from "./chrome/NestedBlockHandles.tsx";
import {
  BlockHandleMenu,
  type TableMenuControls,
} from "./chrome/BlockHandleMenu.tsx";
import { DocumentToc } from "./chrome/DocumentToc.tsx";
import { EditorDialog } from "./chrome/EditorDialog.tsx";
import { EditorIcon } from "./chrome/EditorIcon.tsx";
import { LinkPreviewPopover } from "./chrome/LinkPreviewPopover.tsx";
import { IconButton } from "./chrome/IconButton.tsx";
import {
  ImageCropModal,
  type ImageCropTarget,
} from "./chrome/ImageCropModal.tsx";
import {
  ImageLightbox,
  type ImageLightboxTarget,
} from "./chrome/ImageLightbox.tsx";
import { TableGridPicker } from "./chrome/TableGridPicker.tsx";
import { TableInsertGuide } from "./chrome/TableInsertGuide.tsx";
import { TablePopToolbar } from "./chrome/TablePopToolbar.tsx";
import { TextColorControl } from "./chrome/ColorPickerPanels.tsx";
import {
  documentLinkRequest,
  documentLinkSelection,
  removeDocumentLink,
  type DocumentLinkRequest,
} from "../core/documentLinks.ts";
export type { DocumentLinkRequest } from "../core/documentLinks.ts";
export type { SnippetCopyResult } from "../core/snippetCopy.ts";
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
import { useKdocEditor } from "./useKdocEditor.ts";

export type KdocEditorMode = "edit" | "preview";

/** 插入菜单条目：与核心 `insertKinds` 同构，宿主可传入受限集合。 */
export type KdocInsertKind = readonly [kind: string, label: string];

export interface KdocEditorChrome {
  blockRail?: boolean;
  blockMenu?: boolean;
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
  /** 已由宿主经 Adapter 转换的 Tiptap JSON。 */
  value: JSONContent;
  onChange?: (value: JSONContent) => void;
  editable?: boolean;
  mode?: KdocEditorMode;
  restriction?: EditorBlockRestriction;
  ariaLabel?: string;
  /** 文档语言标识：驱动空文档提示与 Callout 等块级内置标签的 i18n 渲染；缺省使用中文。 */
  locale?: string;

  imageDisplay: ImageDisplayRef;
  attachmentDisplay: AttachmentDisplayRef;
  attachmentActions?: { current: AttachmentActions | null };
  previewHost: KdocPreviewHostRef;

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
}

export interface KdocEditorHandle {
  insertImage(
    assetId: string,
    altText?: string,
    assetVersion?: number,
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
  scrollToBlock(blockId: string): boolean;
  scrollToAnnotation(threadId: string): boolean;
  setLiveStream(live: { text: string; streaming: boolean } | null): void;
  replaceKdocDocument(kdocDoc: unknown): boolean;
  appendKdocDocument(kdocDoc: unknown): boolean;
  getJSON(): JSONContent | null;
  focus(): void;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
}

interface UploadCard {
  id: string;
  name: string;
  status: "uploading" | "failed";
  error?: string;
}

const defaultEmptyHint = "从这里开始。输入内容，或输入 “/” 插入内容…";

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
        ".kdoc-details-body, .kdoc-tab-body, .kdoc-callout-body, .kdoc-step-body, .kdoc-blockquote",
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

/**
 * KDoc 内容编辑外壳：块轨/菜单/斜杠面板/选区气泡/拖拽/上传浮层/表格面板/
 * 图片灯箱与裁剪。文档与 FAQ 工作流（标题、保存、提审、属性、历史）全部
 * 留在宿主，引擎只经 props 与 handle 交互。
 */
export const KdocEditor = forwardRef<KdocEditorHandle, KdocEditorProps>(
  function KdocEditor(
    {
      value,
      onChange,
      editable = true,
      mode = "edit",
      restriction,
      ariaLabel = "正文",
      locale,
      imageDisplay,
      attachmentDisplay,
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
    },
    ref,
  ) {
    const chromeOptions = {
      blockRail: true,
      blockMenu: true,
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
    const aiEnabled = Boolean(aiAssistant?.enabled && !disabled);
    const canAnnotate = Boolean(onRequestCreateAnnotation);
    const uiLabels = useMemo<KdocUiLabels>(
      () => (locale ? kdocUiLabels(locale) : KDOC_ZH_LABELS),
      [locale],
    );
    const uiLabelsRef = useRef<KdocUiLabels>(uiLabels);
    uiLabelsRef.current = uiLabels;

    const callbacksRef = useRef({
      onChange,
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
    });
    callbacksRef.current = {
      onChange,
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
    };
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
          const base = previewHostPropRef.current.current;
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
    const uploadRef = useRef(uploadImage);
    uploadRef.current = uploadImage;
    const importExternalImageRef = useRef(importExternalImage);
    importExternalImageRef.current = importExternalImage;

    const [menu, setMenu] = useState<{
      kind: "insert" | "block";
      blockPos: number;
      layer: HandleLayer;
    } | null>(null);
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
    const [linkOpen, setLinkOpen] = useState(false);
    const [linkError, setLinkError] = useState("");
    const [selection, setSelection] = useState(false);
    const [selectionVisible, setSelectionVisible] = useState(true);
    const [contextualKey, setContextualKey] = useState("");
    const [colorPickerOpen, setColorPickerOpen] = useState(false);
    const [blockLinkCopied, setBlockLinkCopied] = useState(false);
    // 编辑态文字链接（documentLink mark）的目标预览浮层；触发元素随 DOM
    // 重建会失效，宿主重渲染后下一次点击自然重建。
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
    const hadAiSessionRef = useRef(false);
    const externalLiveStreamRef = useRef<{
      text: string;
      streaming: boolean;
    } | null>(null);
    const aiRestoreFocusRef = useRef<HTMLElement | null>(null);
    const [slash, setSlash] = useState<{ open: boolean; index: number } | null>(
      null,
    );
    const slashRef = useRef(slash);
    slashRef.current = slash;
    const [slashAnchor, setSlashAnchor] = useState<{
      top: number;
      left: number;
      flipTop: number;
    } | null>(null);
    const [tablePicker, setTablePicker] = useState<{
      top: number;
      left: number;
      anchorPos?: number | null;
      placement?: BlockInsertPlacement;
    } | null>(null);
    const [hoverBlock, setHoverBlock] = useState<BlockBox | null>(null);
    const hoverBlockRef = useRef<BlockBox | null>(null);
    hoverBlockRef.current = hoverBlock;
    const [selectionBlock, setSelectionBlock] = useState<BlockBox | null>(null);
    const selectionBlockRef = useRef<BlockBox | null>(null);
    selectionBlockRef.current = selectionBlock;
    const [hoverSubBlock, setHoverSubBlock] = useState<NestedBlockBox | null>(
      null,
    );
    const hoverSubBlockRef = useRef<NestedBlockBox | null>(null);
    hoverSubBlockRef.current = hoverSubBlock;
    const [selectionSubBlock, setSelectionSubBlock] =
      useState<NestedBlockBox | null>(null);
    const selectionSubBlockRef = useRef<NestedBlockBox | null>(null);
    selectionSubBlockRef.current = selectionSubBlock;
    const [selectionMidBlocks, setSelectionMidBlocks] = useState<
      NestedBlockBox[]
    >([]);
    const selectionMidBlocksRef = useRef<NestedBlockBox[]>([]);
    selectionMidBlocksRef.current = selectionMidBlocks;
    const [editorFocused, setEditorFocused] = useState(false);
    const [handlesSuppressed, setHandlesSuppressed] = useState(false);
    const handlesSuppressedRef = useRef(false);
    handlesSuppressedRef.current = handlesSuppressed;
    const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
    const [dragging, setDragging] = useState(false);
    const [menuAnchor, setMenuAnchor] = useState<{
      top: number;
      left: number;
      flipTop: number;
    } | null>(null);
    const [bubbleAnchor, setBubbleAnchor] = useState<{
      top: number;
      bottom: number;
      left: number;
      /** 表格选区：表格左缘（页面坐标），用于避让左上角菜单按钮。 */
      tableLeft?: number;
    } | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
    const setRootNode = useCallback((node: HTMLDivElement | null) => {
      rootRef.current = node;
      setStageEl(node);
    }, []);
    const menuRef = useRef<HTMLDivElement>(null);
    const slashMenuRef = useRef<HTMLDivElement>(null);
    const bubbleRef = useRef<HTMLDivElement>(null);
    const [placedMenu, setPlacedMenu] = useState<{
      top: number;
      left: number;
      scrollMaxHeight?: number;
    } | null>(null);
    const [placedSlash, setPlacedSlash] = useState<{
      top: number;
      left: number;
      maxHeight?: number;
    } | null>(null);
    const pendingInsertAnchor = useRef<number | null>(null);
    const pendingInsertPlacement = useRef<BlockInsertPlacement | boolean>(
      false,
    );
    const startImageUploadsRef = useRef<(files: File[]) => void>(() => {});
    const startExternalImageImportsRef = useRef<
      (items: PastedExternalImage[]) => void
    >(() => {});
    const slashKeyRef = useRef<
      (view: EditorView, event: KeyboardEvent) => boolean
    >(() => false);
    const slashInsertRef = useRef<(kind: string) => void>(() => {});
    const inlineMathPopoverCloseRef = useRef<(() => void) | null>(null);
    const openInlineMathAtSelectionRef = useRef<() => void>(() => {});

    const menuItems = useMemo(
      () =>
        (insertKinds ?? coreInsertKinds).filter(
          ([kind]) => kind !== "image-upload" || !!uploadImage,
        ),
      [insertKinds, uploadImage],
    );
    const slashItems = useMemo(() => {
      const base = menuItems.map(([kind, label]) => ({
        kind,
        label,
        ...(kind === "inlineMath"
          ? {
              inline: true,
              keywords: "inline math formula latex gongshi hangnei",
            }
          : kind === "mathBlock"
            ? { keywords: "block math formula latex gongshi kuaiji" }
            : kind === "mermaidBlock"
              ? {
                  keywords:
                    "mermaid diagram chart flowchart sequence class er state gantt tubiao liuchengtu",
                }
              : kind === "drawingBlock"
                ? {
                    keywords:
                      "drawing board huaban diagram flowchart architecture sketch 绘图 画板",
                  }
                : {}),
      }));
      return aiEnabled
        ? [{ kind: "ai", label: "AI 写作 · 起草 / 续写 / 结构化" }, ...base]
        : base;
    }, [menuItems, aiEnabled]);

    const initialContent = useMemo(() => contentForEditor(value), [resetKey]);
    const [tocItems, setTocItems] = useState<DocumentTocItem[]>(() =>
      chromeOptions.toc ? extractDocumentTocFromJson(initialContent) : [],
    );
    const tocEnabledRef = useRef(chromeOptions.toc);
    tocEnabledRef.current = chromeOptions.toc;
    const syncToc = useCallback((e: Editor) => {
      if (!tocEnabledRef.current) return;
      const next = extractDocumentToc(e.state.doc);
      setTocItems((prev) => (tocItemsEqual(prev, next) ? prev : next));
    }, []);

    /**
     * Tiptap 3 的 useEditor 默认不在事务时重渲染；当选区在同一顶层块内切换
     * （例如在同一个 Tabs 内点击切换页签，或进入嵌套的 Details/CodeBlock）
     * 时，必须把当前上下文节点 id 与标题同步到 React state，否则顶部工具栏
     * 的输入控件会停留在旧标签/旧块的状态。
     */
    const syncContextual = useCallback((e: Editor) => {
      const next = contextualStateKey(e);
      setContextualKey((prev) => (prev === next ? prev : next));
    }, []);

    const stageOf = (el: HTMLElement | null) =>
      el?.closest<HTMLElement>(".editor-page") ?? el;

    /** P2-T028: 斜杠面板随文档/选区同步。 */
    const syncSlash = useCallback(
      (e: Editor) => {
        setSlash((prev) => {
          if (!prev?.open) return prev;
          const ctx = slashContextAtCursor(e.state);
          if (!ctx) return null;
          const count = filterSlashItems(slashItems, ctx.query, {
            inlineOnly: ctx.inlineOnly,
            state: e.state,
            anchorPos: ctx.from,
            restriction,
          }).length;
          return {
            open: true,
            index: Math.min(prev.index, Math.max(0, count - 1)),
          };
        });
      },
      [slashItems, restriction],
    );

    /** Re-measure the selection's block and the bubble anchor after any change. */
    const syncFloating = useCallback((e: Editor) => {
      const page = stageOf(rootRef.current);
      if (!page) return;
      const sel = e.state.selection;
      const isSelVisible = (() => {
        if (!page.isConnected || !e.view.dom.isConnected) return true;
        try {
          if (sel instanceof NodeSelection) {
            const nodeDOM = e.view.nodeDOM(sel.from);
            if (nodeDOM instanceof Node) {
              return isDomNodeVisibleInEditor(nodeDOM, page);
            }
          }
          const domAt = e.view.domAtPos(sel.from);
          return isDomNodeVisibleInEditor(domAt.node, page);
        } catch {
          return true;
        }
      })();
      setSelectionVisible((prev) =>
        prev === isSelVisible ? prev : isSelVisible,
      );
      const next = measureBlock(e, page, selectionBlockPos(e));
      setSelectionBlock((prev) => (sameBlock(prev, next) ? prev : next));
      if (!isSelVisible) {
        setSelectionSubBlock((prev) => (prev === null ? prev : null));
        setSelectionMidBlocks((prev) => (prev.length === 0 ? prev : []));
        setBubbleAnchor((prev) => (prev === null ? prev : null));
        return;
      }
      const subPos = selectionSubBlockPos(e.state);
      const nextSub =
        subPos === null ? null : measureNestedSubBlock(e, page, subPos);
      if (!sameNestedBlock(selectionSubBlockRef.current, nextSub)) {
        setHoverSubBlock(null);
        setSelectionSubBlock(nextSub);
      }
      const nextMid = selectionAncestorContainerPositions(e.state)
        .map((pos) => measureContainerBlock(e, page, pos))
        .filter((item): item is NestedBlockBox => item !== null);
      if (!sameNestedBlockList(selectionMidBlocksRef.current, nextMid)) {
        setSelectionMidBlocks(nextMid);
      }
      const pageRect = page.getBoundingClientRect();
      if (slashRef.current?.open) {
        const ctx = slashContextAtCursor(e.state);
        if (ctx) {
          try {
            const caret = e.view.coordsAtPos(ctx.from);
            const nextSlashAnchor = {
              top: caret.bottom - pageRect.top + 6,
              left: caret.left - pageRect.left,
              flipTop: caret.top - pageRect.top - 6,
            };
            setSlashAnchor((prev) =>
              prev &&
              Math.abs(prev.top - nextSlashAnchor.top) < 0.5 &&
              Math.abs(prev.left - nextSlashAnchor.left) < 0.5 &&
              Math.abs(prev.flipTop - nextSlashAnchor.flipTop) < 0.5
                ? prev
                : nextSlashAnchor,
            );
          } catch {
            // Unlaid-out test DOMs may throw in coordsAtPos.
          }
        }
      }
      const tableAtSelection = (): HTMLTableElement | null => {
        try {
          const domAtPos = e.view.domAtPos(sel.from);
          const node =
            domAtPos.node instanceof HTMLElement
              ? domAtPos.node
              : domAtPos.node.parentElement;
          return node?.closest("table") ?? null;
        } catch {
          return null;
        }
      };
      if (sel instanceof NodeSelection) {
        const name = sel.node.type.name;
        const allowReadonlyBlockBubble =
          (preview || !editable) && canAnnotate && sel.node.isBlock;
        if (
          name !== "image" &&
          name !== "attachment" &&
          !allowReadonlyBlockBubble
        ) {
          setBubbleAnchor(null);
          return;
        }
        try {
          const nodeDOM = e.view.nodeDOM(sel.from);
          if (
            nodeDOM instanceof Node &&
            !isDomNodeVisibleInEditor(nodeDOM, page)
          ) {
            setBubbleAnchor(null);
            return;
          }
          const targetDOM =
            nodeDOM instanceof HTMLElement
              ? (nodeDOM.querySelector<HTMLElement>(
                  ".kdoc-drawing-frame, .image-figure",
                ) ?? nodeDOM)
              : null;
          const rect = targetDOM ? targetDOM.getBoundingClientRect() : null;
          const start = e.view.coordsAtPos(sel.from);
          const tableDOM = tableAtSelection();
          if (tableDOM && !isDomNodeVisibleInEditor(tableDOM, page)) {
            setBubbleAnchor(null);
            return;
          }
          setBubbleAnchor({
            top: (rect?.top ?? start.top) - pageRect.top,
            bottom: (rect?.bottom ?? start.bottom) - pageRect.top,
            left:
              (rect ? (rect.left + rect.right) / 2 : start.left + 24) -
              pageRect.left,
            ...(tableDOM
              ? {
                  tableLeft:
                    tableDOM.getBoundingClientRect().left - pageRect.left,
                }
              : {}),
          });
        } catch {
          setBubbleAnchor(null);
        }
        return;
      }
      const isCell = isCellSelection(sel);
      if (
        !isCell &&
        sel.empty &&
        !documentLinkSelection(e.state)?.occurrenceId
      ) {
        setBubbleAnchor(null);
        return;
      }
      if (isCell) {
        try {
          const tableDOM = tableAtSelection();
          if (tableDOM && isDomNodeVisibleInEditor(tableDOM, page)) {
            const tableRect = tableDOM.getBoundingClientRect();
            // 以实际选中的单元格并集居中；coordsAtPos(sel.to) 在单元格边界
            // 会解析到相邻单元格/行尾，导致气泡偏向一侧（用户反馈）。
            const selected = Array.from(
              tableDOM.querySelectorAll<HTMLElement>(
                "td.selectedCell, th.selectedCell",
              ),
            );
            let left = tableRect.left;
            let right = tableRect.right;
            if (selected.length > 0) {
              const rects = selected.map((cell) =>
                cell.getBoundingClientRect(),
              );
              left = Math.min(...rects.map((rect) => rect.left));
              right = Math.max(...rects.map((rect) => rect.right));
            } else {
              const start = e.view.coordsAtPos(sel.from);
              const end = e.view.coordsAtPos(sel.to);
              left = Math.min(start.left, end.left);
              right = Math.max(start.left, end.left);
            }
            const tableTop = tableRect.top - pageRect.top;
            // 表格上方存在 8px 行列辅助导轨与 -24px 加列圆点，气泡锚点上沿
            // 抬高 20px（-8px 全局偏移后底边在 tableTop - 28px），完全避开圆点。
            setBubbleAnchor({
              top: tableTop - 20,
              bottom: tableRect.bottom - pageRect.top,
              left: (left + right) / 2 - pageRect.left,
              tableLeft: tableRect.left - pageRect.left,
            });
            return;
          }
          if (tableDOM) {
            setBubbleAnchor(null);
            return;
          }
        } catch {
          // fallback
        }
      }
      try {
        // 只用 ProseMirror 的同步几何（coordsAtPos + 选区首尾块矩形）：
        // window.getSelection() 在 ProseMirror 把 state 选区写回 DOM 之前
        // 仍是上一帧的旧范围，直接读取会把气泡贴到页面左上角。多行选区
        // 用首尾块矩形并集的中点，避免退回"行首 + 24px"。
        const start = e.view.coordsAtPos(sel.from);
        const end = e.view.coordsAtPos(sel.to);
        const sameLine = Math.abs(start.top - end.top) < 4;
        const blockRectAt = (pos: number): DOMRect | null => {
          try {
            const domAtPos = e.view.domAtPos(pos);
            const node =
              domAtPos.node instanceof HTMLElement
                ? domAtPos.node
                : domAtPos.node.parentElement;
            return (
              node
                ?.closest<HTMLElement>(
                  "p, h1, h2, h3, h4, h5, h6, li, td, th, blockquote, pre, aside",
                )
                ?.getBoundingClientRect() ?? null
            );
          } catch {
            return null;
          }
        };
        let left = (start.left + end.left) / 2;
        if (!sameLine) {
          const rects = [blockRectAt(sel.from), blockRectAt(sel.to)].filter(
            (rect): rect is DOMRect => rect !== null,
          );
          if (rects.length > 0) {
            const leftEdge = Math.min(...rects.map((rect) => rect.left));
            const rightEdge = Math.max(...rects.map((rect) => rect.right));
            left = (leftEdge + rightEdge) / 2;
          } else {
            left = start.left + 24;
          }
        }
        const anchor: {
          top: number;
          bottom: number;
          left: number;
          tableLeft?: number;
        } = {
          top: start.top - pageRect.top,
          bottom:
            (sameLine ? Math.max(start.bottom, end.bottom) : end.bottom) -
            pageRect.top,
          left: left - pageRect.left,
        };
        // 表格内文本选区的气泡同样避让表格左上角菜单按钮，并在贴近首行时避让顶部列导轨与 + 圆点。
        const tableDOM = tableAtSelection();
        if (tableDOM) {
          if (!isDomNodeVisibleInEditor(tableDOM, page)) {
            setBubbleAnchor(null);
            return;
          }
          const tableRect = tableDOM.getBoundingClientRect();
          const tableTop = tableRect.top - pageRect.top;
          anchor.tableLeft = tableRect.left - pageRect.left;
          if (anchor.top - tableTop < 24) {
            anchor.top = Math.min(anchor.top, tableTop - 20);
          }
        }
        setBubbleAnchor(anchor);
      } catch {
        setBubbleAnchor(null);
      }
    }, []);

    // 选区/文档变化时立即按 ProseMirror state 定位，并在下一帧再测一次
    // （字体/布局落定、DOM Selection 同步完成后的最终位置）。
    const floatingFrameRef = useRef(0);
    const canAnnotateRef = useRef(canAnnotate);
    canAnnotateRef.current = canAnnotate;
    const notifyResolvedIfChanged = useCallback(
      (resolved: readonly ResolvedAnnotationAnchor[]) => {
        const sig = resolvedAnnotationSignature(resolved);
        if (sig === lastResolvedSignatureRef.current) return;
        lastResolvedSignatureRef.current = sig;
        callbacksRef.current.onAnnotationAnchorsResolved?.(resolved);
      },
      [],
    );
    const scheduleFloating = useCallback(
      (e: Editor) => {
        if (e.isDestroyed) return;
        syncFloating(e);
        if (floatingFrameRef.current)
          cancelAnimationFrame(floatingFrameRef.current);
        floatingFrameRef.current = requestAnimationFrame(() => {
          floatingFrameRef.current = 0;
          if (!e.isDestroyed) syncFloating(e);
        });
      },
      [syncFloating],
    );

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
        hostHooks: {
          onImageFiles: (files: File[]) => startImageUploadsRef.current(files),
          onExternalImages:
            uploadImage || importExternalImage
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
          if (slashKeyRef.current(view, event)) return true;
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
            event.key === "/" &&
            !event.isComposing &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            shouldOpenSlashOnKey(view.state)
          ) {
            const page = stageOf(rootRef.current);
            if (page) {
              const pageRect = page.getBoundingClientRect();
              const caret = view.coordsAtPos(view.state.selection.from);
              setSlashAnchor({
                top: caret.bottom - pageRect.top + 6,
                left: caret.left - pageRect.left,
                flipTop: caret.top - pageRect.top - 6,
              });
            }
            setSlash({ open: true, index: 0 });
            return false;
          }
          return false;
        },
      },
      callbacks: {
        onCreate: ({ editor: e }) => {
          syncContextual(e);
          scheduleFloating(e);
          syncToc(e);
          if (externalLiveStreamRef.current) {
            setDocumentLiveStream(e, externalLiveStreamRef.current);
          }
        },
        onUpdate: ({ editor: e, transaction }) => {
          if (!transaction.docChanged) return;
          syncToc(e);
          syncContextual(e);
          const resolved = getAnnotationHighlightState(e.state)?.resolved;
          if (resolved) notifyResolvedIfChanged(resolved);
          if (!e.isEditable) return;
          callbacksRef.current.onChange?.(editorJSON(e));
          syncSlash(e);
          scheduleFloating(e);
        },
        onSelectionUpdate: ({ editor: e }) => {
          setSelection(!e.state.selection.empty);
          syncContextual(e);
          syncSlash(e);
          scheduleFloating(e);
        },
        onFocus: ({ editor: e }) => {
          setEditorFocused(true);
          setHandlesSuppressed(false);
          scheduleFloating(e);
        },
        onBlur: ({ event }) => {
          const next = event.relatedTarget as Node | null;
          if (next && bubbleRef.current?.contains(next)) return;
          setEditorFocused(false);
        },
      },
      deps: [resetKey],
    });

    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      editor.setEditable(editable && !preview);
      editor.view.dispatch(
        editor.view.state.tr
          .setMeta(tableScrollTabIndexKey, preview || !editable)
          .setMeta("addToHistory", false),
      );
    }, [editor, editable, preview]);

    useEffect(() => {
      uiLabelsRef.current = uiLabels;
      if (!editor || editor.isDestroyed) return;
      syncCalloutTitlesInRoot(editor.view.dom, uiLabels);
    }, [editor, uiLabels]);

    useEffect(() => {
      if (!disabled) return;
      inlineMathPopoverCloseRef.current?.();
      setMenu(null);
      setSlash(null);
      setTablePicker(null);
      if (!canAnnotateRef.current) {
        setBubbleAnchor(null);
      }
      setHoverBlock(null);
      setHoverSubBlock(null);
      setHandlesSuppressed(false);
      setColorPickerOpen(false);
      setLinkOpen(false);
      setLinkPreview(null);
      setCropTarget(null);
    }, [disabled]);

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

    // DOM Selection 同步完成时再测一次气泡锚点（键盘/双击/表格选区都覆盖）。
    useEffect(() => {
      if (!editor) return;
      const onSelectionChange = () => scheduleFloating(editor);
      document.addEventListener("selectionchange", onSelectionChange);
      return () => {
        document.removeEventListener("selectionchange", onSelectionChange);
        if (floatingFrameRef.current) {
          cancelAnimationFrame(floatingFrameRef.current);
          floatingFrameRef.current = 0;
        }
      };
    }, [editor, scheduleFloating]);

    // P2-T021: block link highlight — a node decoration in editor state, never
    // written into the document. Works in the working editor and preview.
    // P8-T008: the same meta also carries the optional inline target context
    // so the exact reference text flashes inside the block.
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

    // 编辑器重建（resetKey/locale 切换）或切到预览态时，旧触发元素已随
    // DOM 重建失效，浮层直接关闭（预览态点击行为本来就是直接跳转）。
    useEffect(() => {
      setLinkPreview(null);
    }, [editor, preview]);

    // 页内锚点跳转（编辑态点击 + 预览态点击共用）：滚动定位 + 2.6s 块闪烁。
    // 目标落在被隐藏的页签面板里时先展开该页签。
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
          // Same-document TOC/preview jumps never carry an inline target;
          // an explicit null clears any leftover inline highlight.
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

    // P3-T034: read-only preview navigation. Same-document `#blockId` links
    // scroll/flash the target; documentLink marks open the target document.
    // Reference popovers own their clicks and are excluded here.
    // 2026-11-26 编辑态扩展：页内锚点同样滚动定位；documentLink mark 点击
    // 打开目标文档简要预览浮层（跳转统一走浮层内的「查看原文」）。站点
    // 读者端不受影响——那里是普通 <a> 直跳。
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
          void previewHost.current?.documentReferences?.open(
            documentId,
            blockId,
          );
          return;
        }
        if (!previewHost.current?.documentReferences) return;
        event.stopPropagation();
        // 捕获该段引用的 occurrenceId：浮层内「更换目标/移除引用」按
        // occurrence 操作既有 mark，不依赖点击后的选区位置。posAtDOM 落在
        // mark 包裹元素边界，marks() 在该处可能只反映相邻文本；nodeAfter/
        // nodeBefore 直接取承载文本的 marks 兜底。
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
        // 同一链接再点一次收起；点击其他链接切换目标。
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
      if (menu) {
        menuRef.current
          ?.querySelector<HTMLButtonElement>("button:not([disabled])")
          ?.focus();
      }
      if (editor && !editor.isDestroyed) {
        setInsertAnchorHighlight(
          editor,
          menu?.kind === "insert" ? menu.blockPos : null,
        );
      }
    }, [menu, editor]);

    useEffect(() => {
      if (!notice) return;
      const timer = window.setTimeout(() => setNotice(""), 2600);
      return () => window.clearTimeout(timer);
    }, [notice]);

    // Initial measure once EditorContent has attached the view, then keep up
    // with window resizes.
    useEffect(() => {
      if (!editor) return;
      let raf = 0;
      const measure = () => {
        if (!editor.view.dom.isConnected) {
          raf = requestAnimationFrame(measure);
          return;
        }
        syncFloating(editor);
      };
      measure();
      const resize = () => syncFloating(editor);
      window.addEventListener("resize", resize);
      return () => {
        if (raf) cancelAnimationFrame(raf);
        window.removeEventListener("resize", resize);
      };
    }, [editor, syncFloating]);

    // 滚动/画布尺寸变化时重新读取选区坐标：否则气泡会停留在旧位置
    // （打开属性侧栏、滚动页面后尤其明显）。滚动事件不冒泡，直接监听
    // 最近的滚动容器。
    useEffect(() => {
      if (!editor) return;
      const page = stageOf(rootRef.current);
      const canvas = page?.closest<HTMLElement>(".editor-canvas");
      if (!page) return;
      let frame = 0;
      const schedule = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (!editor.isDestroyed) syncFloating(editor);
        });
      };
      canvas?.addEventListener("scroll", schedule, { passive: true });
      const observer = new ResizeObserver(schedule);
      observer.observe(page);
      return () => {
        if (frame) cancelAnimationFrame(frame);
        canvas?.removeEventListener("scroll", schedule);
        observer.disconnect();
      };
    }, [editor, syncFloating]);

    // Hover tracking: the handle follows the block nearest to the pointer,
    // and yields back to the active cursor when typing or closing a menu.
    useEffect(() => {
      const page = stageOf(rootRef.current);
      if (!editor || !page) return;
      const dom = editor.view.dom;
      let frame = 0;
      const move = (event: MouseEvent) => {
        const target = event.target as Element | null;
        if (target?.closest(".block-handle")) {
          lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
          return;
        }
        const prevPtr = lastPointerPosRef.current;
        if (
          handlesSuppressedRef.current &&
          prevPtr &&
          Math.abs(event.clientX - prevPtr.x) < 1 &&
          Math.abs(event.clientY - prevPtr.y) < 1
        ) {
          return;
        }
        lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          const tablePosCandidate =
            hoverBlockRef.current &&
            safeNodeAt(editor.state.doc, hoverBlockRef.current.pos)?.type
              .name === "table"
              ? hoverBlockRef.current.pos
              : selectionBlockRef.current &&
                  safeNodeAt(editor.state.doc, selectionBlockRef.current.pos)
                    ?.type.name === "table"
                ? selectionBlockRef.current.pos
                : null;
          let lockedOuterTablePos: number | null = null;
          if (tablePosCandidate !== null) {
            try {
              const nodeDom = editor.view.nodeDOM(tablePosCandidate);
              const tblEl =
                nodeDom instanceof HTMLElement
                  ? nodeDom.tagName === "TABLE"
                    ? nodeDom
                    : nodeDom.querySelector("table")
                  : null;
              if (tblEl && isDomNodeVisibleInEditor(tblEl, page)) {
                const r = tblEl.getBoundingClientRect();
                if (
                  event.clientX >= r.left - 80 &&
                  event.clientX <= r.left + 20 &&
                  event.clientY >= r.top - 48 &&
                  event.clientY <= r.top + 8
                ) {
                  lockedOuterTablePos = tablePosCandidate;
                }
              }
            } catch {
              // 文档变更窗口忽略过期位置
            }
          }
          const pos = lockedOuterTablePos ?? blockPosAtY(editor, event.clientY);
          const next = pos === null ? null : measureBlock(editor, page, pos);
          setHoverBlock((prev) => (sameBlock(prev, next) ? prev : next));

          let nextSub: NestedBlockBox | null = null;
          const selSub = selectionSubBlockRef.current;
          let handledBySelectedCell = false;
          if (selSub?.inTableCell) {
            try {
              const cellBlockDom = editor.view.nodeDOM(selSub.pos);
              const tblEl =
                cellBlockDom instanceof HTMLElement
                  ? cellBlockDom.closest("table")
                  : null;
              if (tblEl && isDomNodeVisibleInEditor(tblEl, page)) {
                const tr = tblEl.getBoundingClientRect();
                const scrollWrap = tblEl.closest(
                  ".kdoc-table-scroll, .tableWrapper",
                );
                const sr = scrollWrap?.getBoundingClientRect();
                const leftEdge = sr ? Math.max(tr.left, sr.left) : tr.left;
                const rightEdge = sr ? Math.min(tr.right, sr.right) : tr.right;
                if (
                  event.clientX >= leftEdge - 72 &&
                  event.clientX <= rightEdge + 12 &&
                  event.clientY >= tr.top &&
                  event.clientY <= tr.bottom
                ) {
                  nextSub = measureNestedSubBlock(editor, page, selSub.pos);
                  handledBySelectedCell = true;
                }
              }
            } catch {
              // 选区变化过渡期忽略过期节点
            }
          }
          if (!handledBySelectedCell) {
            const subPos = nestedSubBlockPosAtPoint(
              editor,
              page,
              event.clientX,
              event.clientY,
              event.target,
            );
            nextSub =
              subPos === null
                ? null
                : measureNestedSubBlock(editor, page, subPos);
          }
          setHoverSubBlock((prev) =>
            sameNestedBlock(prev, nextSub) ? prev : nextSub,
          );
        });
      };
      const leave = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        setHoverBlock(null);
        setHoverSubBlock(null);
      };
      const dismissOnEdit = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        setHoverBlock((prev) => (prev === null ? prev : null));
        setHoverSubBlock((prev) => (prev === null ? prev : null));
        setHandlesSuppressed((prev) => (prev ? prev : true));
      };
      const keyDown = (event: KeyboardEvent) => {
        if (
          event.key === "Shift" ||
          event.key === "Control" ||
          event.key === "Meta" ||
          event.key === "Alt"
        ) {
          return;
        }
        dismissOnEdit();
      };
      const mouseDown = () => {
        setHandlesSuppressed((prev) => (prev ? false : prev));
        setHoverBlock((prev) => (prev === null ? prev : null));
        setHoverSubBlock((prev) => (prev === null ? prev : null));
      };
      const safeDomVisible = (pos: number): boolean => {
        if (
          !Number.isInteger(pos) ||
          pos < 0 ||
          pos >= editor.state.doc.content.size
        ) {
          return false;
        }
        try {
          const nodeDom = editor.view.nodeDOM(pos);
          return (
            nodeDom instanceof Node && isDomNodeVisibleInEditor(nodeDom, page)
          );
        } catch {
          return false;
        }
      };
      const onVisibilitySync = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        setHoverBlock((prev) =>
          prev && safeDomVisible(prev.pos) ? prev : null,
        );
        setHoverSubBlock(null);
        setMenu((prev) =>
          prev && safeDomVisible(prev.blockPos) ? prev : null,
        );
        setLinkPreview((prev) =>
          prev && isDomNodeVisibleInEditor(prev.trigger, page) ? prev : null,
        );
        syncFloating(editor);
      };
      page.addEventListener("mousemove", move);
      page.addEventListener("mouseleave", leave);
      page.addEventListener(EDITOR_VISIBILITY_SYNC_EVENT, onVisibilitySync);
      page.addEventListener("toggle", onVisibilitySync, true);
      dom.addEventListener("keydown", keyDown);
      dom.addEventListener("beforeinput", dismissOnEdit);
      dom.addEventListener("compositionstart", dismissOnEdit);
      dom.addEventListener("mousedown", mouseDown, true);
      return () => {
        page.removeEventListener("mousemove", move);
        page.removeEventListener("mouseleave", leave);
        page.removeEventListener(
          EDITOR_VISIBILITY_SYNC_EVENT,
          onVisibilitySync,
        );
        page.removeEventListener("toggle", onVisibilitySync, true);
        dom.removeEventListener("keydown", keyDown);
        dom.removeEventListener("beforeinput", dismissOnEdit);
        dom.removeEventListener("compositionstart", dismissOnEdit);
        dom.removeEventListener("mousedown", mouseDown, true);
        if (frame) cancelAnimationFrame(frame);
      };
    }, [editor, syncFloating]);

    // A mouse selection in progress must not pop the bubble under the pointer.
    useEffect(() => {
      if (!editor) return;
      const dom = editor.view.dom;
      const down = (event: MouseEvent) => {
        if (event.button === 0) setDragging(true);
      };
      const up = () => setDragging(false);
      dom.addEventListener("mousedown", down);
      document.addEventListener("mouseup", up);
      return () => {
        dom.removeEventListener("mousedown", down);
        document.removeEventListener("mouseup", up);
      };
    }, [editor]);

    // Pointer-down anywhere outside the floating layer closes it.
    useEffect(() => {
      if (!menu && !slash?.open) return;
      const down = (event: PointerEvent) => {
        const target = event.target as Node | null;
        if (
          !target ||
          menuRef.current?.contains(target) ||
          slashMenuRef.current?.contains(target) ||
          (target instanceof Element &&
            rootRef.current?.contains(target) &&
            Boolean(target.closest(".block-handle")))
        )
          return;
        setMenu(null);
        setSlash(null);
        setSlashAnchor(null);
      };
      document.addEventListener("pointerdown", down, true);
      return () => document.removeEventListener("pointerdown", down, true);
    }, [menu, slash?.open]);

    const getVisiblePageBounds = useCallback(
      (page: HTMLElement): FloatingViewportBounds => {
        const pageRect = page.getBoundingClientRect();
        const scrollContainer =
          page.closest<HTMLElement>(".editor-canvas") ??
          findScrollParent(rootRef.current);
        const boundsRect = scrollContainer?.getBoundingClientRect();
        const viewTop = Math.max(boundsRect ? boundsRect.top : 0, 0);
        const viewBottom = Math.min(
          boundsRect ? boundsRect.bottom : window.innerHeight,
          window.innerHeight,
        );
        const viewLeft = Math.max(boundsRect ? boundsRect.left : 0, 0);
        const viewRight = Math.min(
          boundsRect ? boundsRect.right : window.innerWidth,
          window.innerWidth,
        );
        return {
          top: viewTop - pageRect.top,
          bottom: viewBottom - pageRect.top,
          left: viewLeft - pageRect.left,
          right: viewRight - pageRect.left,
        };
      },
      [],
    );

    const activeSlashCtx =
      editor &&
      slash?.open &&
      !disabled &&
      chromeOptions.slashMenu &&
      slashAnchor
        ? slashContextAtCursor(editor.state)
        : null;
    const activeSlashItems = activeSlashCtx
      ? filterSlashItems(slashItems, activeSlashCtx.query, {
          inlineOnly: activeSlashCtx.inlineOnly,
          state: editor.state,
          anchorPos: activeSlashCtx.from,
          restriction,
        })
      : [];

    const placeBlockMenu = useCallback(() => {
      const el = menuRef.current;
      const page = stageOf(rootRef.current);
      if (!menu || !el || !menuAnchor || !page) {
        setPlacedMenu((prev) => (prev === null ? prev : null));
        return;
      }
      const scrollEl = el.querySelector<HTMLElement>(".editor-menu-scroll");
      const prevMaxHeight = scrollEl?.style.maxHeight ?? "";
      if (scrollEl) scrollEl.style.maxHeight = "";
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      const chromeHeight = scrollEl
        ? Math.max(0, height - scrollEl.offsetHeight)
        : 0;
      if (scrollEl) scrollEl.style.maxHeight = prevMaxHeight;
      const placed = computeFloatingMenuPlacement(
        menuAnchor,
        { width, height },
        getVisiblePageBounds(page),
        { strategy: "prefer-full", padding: 8 },
      );
      const scrollMaxHeight =
        placed.maxHeight !== undefined
          ? Math.max(80, placed.maxHeight - chromeHeight)
          : undefined;
      setPlacedMenu((prev) =>
        prev &&
        prev.top === placed.top &&
        prev.left === placed.left &&
        prev.scrollMaxHeight === scrollMaxHeight
          ? prev
          : { top: placed.top, left: placed.left, scrollMaxHeight },
      );
    }, [menu, menuAnchor, getVisiblePageBounds]);

    const placeSlashMenu = useCallback(() => {
      const el = slashMenuRef.current;
      const page = stageOf(rootRef.current);
      if (
        !slash?.open ||
        disabled ||
        !chromeOptions.slashMenu ||
        !el ||
        !slashAnchor ||
        !page
      ) {
        setPlacedSlash((prev) => (prev === null ? prev : null));
        return;
      }
      const prevMaxHeight = el.style.maxHeight;
      el.style.maxHeight = "";
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      el.style.maxHeight = prevMaxHeight;
      const placed = computeFloatingMenuPlacement(
        slashAnchor,
        { width, height },
        getVisiblePageBounds(page),
        { strategy: "avoid-anchor", padding: 8 },
      );
      setPlacedSlash((prev) =>
        prev &&
        prev.top === placed.top &&
        prev.left === placed.left &&
        prev.maxHeight === placed.maxHeight
          ? prev
          : {
              top: placed.top,
              left: placed.left,
              maxHeight: placed.maxHeight,
            },
      );
    }, [
      slash?.open,
      disabled,
      chromeOptions.slashMenu,
      slashAnchor,
      getVisiblePageBounds,
    ]);

    // Keep `+` / block menu inside the visible canvas without needing page scroll.
    useLayoutEffect(() => {
      placeBlockMenu();
    }, [placeBlockMenu, menuItems.length, aiEnabled, canAnnotate]);

    // Keep `/` slash menu inside the visible canvas without covering the caret line.
    useLayoutEffect(() => {
      placeSlashMenu();
    }, [placeSlashMenu, activeSlashCtx?.query, activeSlashItems.length]);

    // Scroll the slash menu list when navigating with ArrowUp / ArrowDown.
    useLayoutEffect(() => {
      if (!slash?.open) return;
      const menuEl = slashMenuRef.current;
      if (!menuEl || menuEl.clientHeight <= 0) return;
      const activeEl = menuEl.querySelector<HTMLElement>(
        '[role="option"][aria-selected="true"]',
      );
      if (!activeEl) return;
      const nextScrollTop = computeScrollIntoViewTop({
        itemTop: activeEl.offsetTop,
        itemHeight: activeEl.offsetHeight,
        scrollTop: menuEl.scrollTop,
        clientHeight: menuEl.clientHeight,
        padding: 5,
      });
      if (nextScrollTop !== null) {
        menuEl.scrollTop = nextScrollTop;
      }
    }, [
      slash?.open,
      slash?.index,
      activeSlashCtx?.query,
      activeSlashItems.length,
      placedSlash?.maxHeight,
    ]);

    // Re-clamp open floating menus when the canvas scrolls or window resizes.
    useEffect(() => {
      if (!menu && !slash?.open) return;
      const page = stageOf(rootRef.current);
      const scrollContainer =
        page?.closest<HTMLElement>(".editor-canvas") ??
        findScrollParent(rootRef.current);
      let frame = 0;
      const schedule = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          placeBlockMenu();
          placeSlashMenu();
        });
      };
      scrollContainer?.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("resize", schedule);
      return () => {
        if (frame) cancelAnimationFrame(frame);
        scrollContainer?.removeEventListener("scroll", schedule);
        window.removeEventListener("scroll", schedule);
        window.removeEventListener("resize", schedule);
      };
    }, [menu, slash?.open, placeBlockMenu, placeSlashMenu]);

    // Centre the bubble on the selection, keep it inside the visible canvas,
    // and flip it below the selection when there is no room above.
    useLayoutEffect(() => {
      const el = bubbleRef.current;
      const page = stageOf(rootRef.current);
      if (!el || !page || !bubbleAnchor) return;
      const place = () => {
        const pageRect = page.getBoundingClientRect();
        const canvas = page.closest<HTMLElement>(".editor-canvas");
        const bounds = canvas?.getBoundingClientRect() ?? pageRect;
        const half = el.offsetWidth / 2;
        const visibleLeft = Math.max(pageRect.left, bounds.left);
        const visibleRight = Math.min(pageRect.right, bounds.right);
        const min = Math.max(
          visibleLeft - pageRect.left + half + 4,
          // 表格气泡避开左上角表格菜单按钮（按钮右缘在 tableLeft - 4），
          // 使气泡最左按钮与菜单按钮都能点击。
          bubbleAnchor.tableLeft !== undefined
            ? bubbleAnchor.tableLeft + half + 12
            : Number.NEGATIVE_INFINITY,
        );
        const max = Math.max(min, visibleRight - pageRect.left - half - 4);
        el.style.left = `${Math.min(Math.max(bubbleAnchor.left, min), max)}px`;

        const height = el.offsetHeight;
        const viewTop = Math.min(Math.max(bounds.top, 0), window.innerHeight);
        const viewBottom = Math.min(bounds.bottom, window.innerHeight);
        const aboveTop = pageRect.top + bubbleAnchor.top - height - 8;
        const belowBottom = pageRect.top + bubbleAnchor.bottom + 8 + height;
        let placement: "above" | "below" = "above";
        if (aboveTop < viewTop && belowBottom <= viewBottom) {
          placement = "below";
        }
        const anchorVisible =
          pageRect.top + bubbleAnchor.bottom >= viewTop &&
          pageRect.top + bubbleAnchor.top <= viewBottom;
        el.dataset.placement = anchorVisible ? placement : "hidden";
        const inlineTop =
          placement === "below"
            ? bubbleAnchor.bottom
            : bubbleAnchor.top + Math.max(0, viewTop - aboveTop);
        el.style.top = `${inlineTop}px`;
        // 首次挂载时先隐藏（inline left 还是 0），定位完成后再显示，避免
        // 左上角闪一帧。之后锚点变化在同一 commit 内重排，不会闪烁。
        el.dataset.placed = "true";
      };
      place();
      const observer = new ResizeObserver(place);
      observer.observe(el);
      return () => observer.disconnect();
      // 气泡可能在 dragging→false / selection→true 时才挂载；这些状态变化
      // 也必须触发一次定位，否则首帧会停留在 inline left:0。
    }, [bubbleAnchor, menu, selection, dragging, disabled]);

    // Read-only image click → lightbox (via the stable imageDisplay ref).
    useEffect(() => {
      imageDisplay.current.onPreview = (info) => setLightbox(info);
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

    /** 2026-11-23：在当前标签页之后追加同级标签页（标签名按序号递增）。 */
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

    const findScrollParent = (el: HTMLElement | null): HTMLElement | null => {
      let cur = el?.parentElement ?? null;
      while (cur) {
        const overflowY = window.getComputedStyle(cur).overflowY;
        if (
          (overflowY === "auto" ||
            overflowY === "scroll" ||
            overflowY === "overlay") &&
          cur.scrollHeight > cur.clientHeight
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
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
          const uploaded = await uploadRef.current(item.file);
          const inferredMediaType =
            uploaded.mediaType ??
            (item.file.type === "image/svg+xml" ||
            item.file.name.toLowerCase().endsWith(".svg")
              ? "image/svg+xml"
              : undefined);
          insertImageAsset(
            uploaded.assetId,
            undefined,
            uploaded.assetVersion,
            anchor,
            {
              mediaType: inferredMediaType,
              width: uploaded.width,
              height: uploaded.height,
            },
            placement,
          );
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
      if (!uploadRef.current && !importExternalImageRef.current) return;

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
        assetId: string;
        assetVersion: number;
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
                assetId: uploaded.assetId,
              };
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

              imageDisplay.current.record.pin(
                attrs.id as string,
                uploaded.assetId,
                uploaded.assetVersion,
              );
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

    const openMenuAt = (
      layer: HandleLayer,
      kind: "insert" | "block",
      block: BlockBox,
    ) => {
      const node = safeNodeAt(editor.state.doc, block.pos);
      if (!node) return;
      const { selection } = editor.state;
      const alreadySelected = node.isAtom
        ? selection instanceof NodeSelection && selection.from === block.pos
        : selection.from >= block.pos &&
          selection.to <= block.pos + node.nodeSize &&
          (layer === "outer"
            ? selectionBlockPos(editor) === block.pos
            : layer === "mid"
              ? true
              : selectionSubBlockPos(editor.state) === block.pos);
      if (!alreadySelected) {
        const target = node.isAtom
          ? NodeSelection.create(editor.state.doc, block.pos)
          : TextSelection.near(editor.state.doc.resolve(block.pos + 1));
        if (!editor.state.selection.eq(target))
          editor.view.dispatch(editor.state.tr.setSelection(target));
      }
      setMenuAnchor({
        top: block.top + block.line + HANDLE_SIZE / 2 + 6,
        left: Math.max(8, block.left - (node.type.name === "table" ? 64 : 46)),
        flipTop: block.top + block.line - HANDLE_SIZE / 2 - 6,
      });
      setMenu({ kind, blockPos: block.pos, layer });
    };

    const closeMenu = (focusEditor = true) => {
      setMenu(null);
      setTablePicker(null);
      setHoverBlock(null);
      setHoverSubBlock(null);
      setHandlesSuppressed(false);
      if (focusEditor) editor.view.focus();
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
      aiRestoreFocusRef.current =
        typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      const anchor = captureAiAnchor(editor.state, triggerMode, opts?.blockPos);
      const fallbackBlock = selectionBlock ?? hoverBlock;
      const pageWidth = stageOf(rootRef.current)?.clientWidth ?? 720;
      const rawLeft =
        opts?.coords?.left ??
        (triggerMode === "selection" && bubbleAnchor
          ? bubbleAnchor.left - 220
          : (fallbackBlock?.left ?? 16));
      const clampedLeft = Math.max(
        8,
        Math.min(rawLeft, Math.max(8, pageWidth - 472)),
      );
      const rawTop =
        opts?.coords?.top ??
        (triggerMode === "selection" && bubbleAnchor
          ? bubbleAnchor.bottom + 8
          : (fallbackBlock?.top ?? 16) + 28);
      setMenu(null);
      setTablePicker(null);
      setHoverBlock(null);
      setHoverSubBlock(null);
      setHandlesSuppressed(false);
      setSlash(null);
      setSlashAnchor(null);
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

    // P9-T006：浮层关闭后的焦点回落在 rAF 里执行，locale 切换可能已销毁当前
    // 编辑器实例；对已销毁实例取 view/focus 会抛未捕获异常并使页面报错。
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
      // P9-T006 跟进：取消/关闭浮层时，若 AI 锚点仍是非空 range，收拢为
      // caret。浮层抢焦点后浏览器 DOM selection 可能与 ProseMirror state
      // 脱钩；留下不可见 range 会让下一次 Enter 替换并删除整段正文。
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
        closeMenu();
        return;
      }
      const forceAfter = placement === true || placement === "after";
      if (kind === "image") {
        closeMenu();
        pendingInsertAnchor.current = anchor ?? null;
        pendingInsertPlacement.current = placement;
        callbacksRef.current.onRequestAsset?.({
          kind: "image",
          mode: "insert",
          blockId: blockIdAt(targetPos),
        });
        return;
      }
      if (kind === "attachment") {
        closeMenu();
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
        closeMenu();
        pendingInsertAnchor.current = anchor ?? null;
        pendingInsertPlacement.current = placement;
        uploadInputRef.current?.click();
        return;
      }
      if (kind === "documentRef") {
        closeMenu();
        pendingInsertAnchor.current = anchor ?? null;
        pendingInsertPlacement.current = placement;
        callbacksRef.current.onRequestDocumentRef?.(blockIdAt(targetPos) ?? "");
        return;
      }
      if (kind === "snippetRef") {
        closeMenu();
        pendingInsertAnchor.current = anchor ?? null;
        pendingInsertPlacement.current = placement;
        callbacksRef.current.onRequestSnippetRef?.(blockIdAt(targetPos) ?? "");
        return;
      }
      if (kind === "drawingBlock") {
        const targetBlockId = blockIdAt(targetPos);
        closeMenu();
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
      if (kind === "table") {
        const menuEl = menuRef.current;
        const pageEl = stageOf(rootRef.current);
        if (pageEl) {
          const pageRect = pageEl.getBoundingClientRect();
          const resolvedPlacement: BlockInsertPlacement =
            placement === true
              ? "after"
              : placement === false
                ? "replace"
                : placement;
          if (menuEl) {
            const menuRect = menuEl.getBoundingClientRect();
            setTablePicker({
              top: Math.max(0, menuRect.top - pageRect.top),
              left: Math.max(0, menuRect.right - pageRect.left + 8),
              anchorPos: anchor ?? null,
              placement: resolvedPlacement,
            });
            return;
          }
          if (slashAnchor) {
            setTablePicker({
              top: Math.max(0, slashAnchor.top),
              left: Math.max(0, slashAnchor.left + 160),
              anchorPos: anchor ?? null,
              placement: resolvedPlacement,
            });
            return;
          }
        }
      }
      if (kind === "inlineMath") {
        closeMenu(false);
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
      // 新插入的折叠块默认展开，让作者可直接编辑标题与正文；已有文档加载
      // 保持默认收起（与读者端一致）。
      if (kind === "details" && typeof content.attrs?.id === "string") {
        const detailsEl = editor.view.dom.querySelector<HTMLDetailsElement>(
          `details.kdoc-details[data-block-id="${CSS.escape(content.attrs.id)}"]`,
        );
        if (detailsEl) detailsEl.open = true;
      }
      closeMenu(kind !== "mathBlock" && kind !== "mermaidBlock");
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

    slashKeyRef.current = (view, event) => {
      const current = slashRef.current;
      if (!current?.open) return false;
      const ctx = slashContextAtCursor(view.state);
      if (!ctx) {
        setSlash(null);
        return false;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlash(null);
        return true;
      }
      const items = filterSlashItems(slashItems, ctx.query, {
        inlineOnly: ctx.inlineOnly,
        state: view.state,
        anchorPos: ctx.from,
        restriction,
      });
      if (items.length === 0) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setSlash({
          open: true,
          index: moveSlashIndex(
            current.index,
            event.key === "ArrowDown" ? 1 : -1,
            items.length,
          ),
        });
        return true;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const item = items[Math.min(current.index, items.length - 1)];
        if (item) slashInsertRef.current(item.kind);
        return true;
      }
      return false;
    };

    slashInsertRef.current = (kind: string) => {
      const currentSlashAnchor = slashAnchor;
      const ctx = slashContextAtCursor(editor.state);
      setSlash(null);
      setSlashAnchor(null);
      if (kind === "inlineMath" || ctx?.inlineOnly) {
        if (ctx) {
          editor.view.dispatch(editor.state.tr.delete(ctx.from, ctx.to));
          if (kind === "inlineMath") {
            inlineMathPopoverCloseRef.current?.();
            inlineMathPopoverCloseRef.current = openInlineMathCreationPopover(
              editor.view,
              {
                from: ctx.from,
                to: ctx.from,
                host: rootRef.current,
                onClose: () => {
                  inlineMathPopoverCloseRef.current = null;
                },
              },
            );
          }
          return;
        }
      }
      const target = slashInsertTarget(
        editor.state.doc,
        editor.state.selection.$from,
      );
      if (target.textRange)
        editor.view.dispatch(
          editor.state.tr.delete(target.textRange.from, target.textRange.to),
        );
      if (kind === "ai") {
        if (aiEnabled) {
          openAiSession("insert", {
            blockPos: target.anchor.pos,
            coords: currentSlashAnchor ?? undefined,
          });
        }
        return;
      }
      insert(kind, target.anchor.pos);
    };

    const activeMenuBlockPos = menu
      ? menu.blockPos
      : selectionDeepestBlockPos(editor);
    const currentBlock = () => safeNodeAt(editor.state.doc, activeMenuBlockPos);
    const blockFormattable = () => {
      const type = currentBlock()?.type.name;
      return type === "paragraph" || type === "heading";
    };
    const currentAlign = (): BlockAlign =>
      blockAlignOf(currentBlock()?.attrs.align);
    const currentIndent = (): number =>
      normalizeIndent(currentBlock()?.attrs.indent);
    const applyBlockAlign = (align: BlockAlign) => {
      const tr = setAlign(editor.state, align);
      if (tr) editor.view.dispatch(tr);
      closeMenu();
    };
    const adjustBlockIndent = (delta: number) => {
      const tr = changeIndent(editor.state, delta);
      if (tr) editor.view.dispatch(tr);
    };
    const tableMenuControls = (): TableMenuControls | null => {
      if (menu?.kind !== "block") return null;
      const pos = activeMenuBlockPos;
      if (safeNodeAt(editor.state.doc, pos)?.type.name !== "table") return null;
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
          distributeTableColumnsEvenly(editor, pos);
          closeMenu();
        },
        onSetBorder: (border) => {
          setTableBorder(border)(editor);
        },
        onResetBorder: () => {
          setTableBorder(UNSET_BORDER)(editor);
        },
      };
    };

    const blockAction = (
      action: "duplicate" | "delete" | "up" | "down" | "cut" | "copy",
    ) => {
      const pos = activeMenuBlockPos;
      const node = safeNodeAt(editor.state.doc, pos);
      if (!node) {
        closeMenu();
        return;
      }
      if (action === "copy") {
        void copyBlockToClipboard(editor, pos).then((ok) => {
          setNotice(ok ? "已复制块内容" : "复制失败，请使用快捷键复制");
        });
        closeMenu();
        return;
      }
      if (action === "cut") {
        void copyBlockToClipboard(editor, pos);
        const delTr = deleteBlockTransaction(editor.state, pos);
        if (delTr) editor.view.dispatch(delTr);
        setNotice("已剪切块内容");
        closeMenu();
        return;
      }
      if (action === "delete") {
        const delTr = deleteBlockTransaction(editor.state, pos);
        if (delTr) editor.view.dispatch(delTr);
        closeMenu();
        return;
      }
      if (action === "duplicate") {
        const dupTr = duplicateBlockTransaction(editor.state, pos, newBlockId);
        if (dupTr) editor.view.dispatch(dupTr);
        closeMenu();
        return;
      }
      if (action === "up" || action === "down") {
        const moveTr = moveBlockTransaction(editor.state, pos, action);
        if (moveTr) editor.view.dispatch(moveTr);
        closeMenu();
      }
    };

    const canMoveUp = canMoveBlockAt(
      editor.state.doc,
      activeMenuBlockPos,
      "up",
    );
    const canMoveDown = canMoveBlockAt(
      editor.state.doc,
      activeMenuBlockPos,
      "down",
    );

    const menuFilteredItems = filterInsertItemsForPos(
      menuItems,
      editor.state,
      activeMenuBlockPos,
      restriction,
    );
    const allowedConvertTargets = allowedConvertTargetsAt(
      editor.state,
      activeMenuBlockPos,
      restriction,
    );
    const isCurrentConvertTarget = (target: BlockConvertTarget) => {
      const node = currentBlock();
      if (!node) return true;
      const [type, level] = target.startsWith("heading-")
        ? (["heading", Number(target.slice(8))] as const)
        : ([target, undefined] as const);
      return (
        node.type.name === type &&
        (type !== "heading" || node.attrs.level === level)
      );
    };
    const convertBlockTo = (target: BlockConvertTarget) => {
      const tr = planBlockConvert(
        editor.state,
        activeMenuBlockPos,
        target,
        {},
        restriction,
      );
      if (tr) editor.view.dispatch(tr);
      closeMenu();
    };

    const copyBlockLink = (blockIdOverride?: string) => {
      const blockId = blockIdOverride ?? currentBlock()?.attrs?.id;
      if (typeof blockId !== "string" || !blockId) {
        closeMenu();
        return;
      }
      callbacksRef.current.onCopyBlockLink?.(blockId);
      setBlockLinkCopied(true);
      closeMenu();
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
              // 更换素材时清除旧图残留尺寸，并在替换为无尺寸 SVG 时给予编辑区半宽默认宽度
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
        scrollToBlock(blockId) {
          if (!editor || editor.isDestroyed || !blockId) return false;
          const selector = `[data-block-id="${CSS.escape(blockId)}"]`;
          const el = editor.view.dom.querySelector<HTMLElement>(selector);
          if (!el) return false;
          // 目标在隐藏的页签面板里时先展开该页签，否则 scrollIntoView 无效。
          revealTabSection(el);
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
          el.scrollIntoView({ block: "center" });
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
          return true;
        },
        scrollToAnnotation(threadId) {
          return scrollToAnnotationInEditor(editor, threadId, {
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
        replaceKdocDocument(kdocDoc) {
          if (!editor) return false;
          return applyWholeDocumentKdocToEditor(editor, kdocDoc, "replace");
        },
        appendKdocDocument(kdocDoc) {
          if (!editor) return false;
          return applyWholeDocumentKdocToEditor(editor, kdocDoc, "append");
        },
        getJSON() {
          if (!editor || editor.isDestroyed) return null;
          return editorJSON(editor);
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
      }),
      // All handle methods read the live editor; the callbacks go through
      // callbacksRef / uploadRef, so the handle itself never goes stale.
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
      } else if (
        typeof window !== "undefined" &&
        typeof navigator !== "undefined" &&
        navigator.clipboard?.writeText
      ) {
        const base = window.location.href.split("#")[0] ?? "";
        void navigator.clipboard.writeText(
          `${base}#${encodeURIComponent(blockId)}`,
        );
      }
      setBlockLinkCopied(true);
      showNotice("块链接已复制到剪贴板");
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

    const documentLinkRange = onRequestDocumentLink
      ? documentLinkSelection(editor.state)
      : null;
    const bubbleMounted =
      !!bubbleAnchor &&
      selectionVisible &&
      (selection || Boolean(documentLinkRange?.occurrenceId)) &&
      !dragging &&
      !menu &&
      (!disabled || canAnnotate);
    const bubbleIdle =
      disabled && canAnnotate
        ? false
        : !(editorFocused || linkOpen || colorPickerOpen || Boolean(aiSession));
    const handleBlock = (menu ? null : hoverBlock) ?? selectionBlock;
    const outerHandleNode = handleBlock
      ? safeNodeAt(editor.state.doc, handleBlock.pos)
      : null;
    const outerSuppressed =
      handlesSuppressed && isBasicEditableBlockType(outerHandleNode?.type.name);
    const handleVisible =
      !!handleBlock &&
      (hoverBlock !== null ||
        (editorFocused && !outerSuppressed) ||
        menu?.layer === "outer");
    const innerHandleBlock =
      (menu?.layer === "inner"
        ? hoverSubBlock?.pos === menu.blockPos
          ? hoverSubBlock
          : selectionSubBlock
        : hoverSubBlock) ?? selectionSubBlock;
    const innerHandleNode = innerHandleBlock
      ? safeNodeAt(editor.state.doc, innerHandleBlock.pos)
      : null;
    const innerSuppressed =
      handlesSuppressed && isBasicEditableBlockType(innerHandleNode?.type.name);
    const innerHandleVisible =
      !!innerHandleBlock &&
      (hoverSubBlock !== null ||
        (editorFocused && !innerSuppressed) ||
        menu?.layer === "inner");
    const midHandleBlocks =
      selectionVisible &&
      (editorFocused || hoverSubBlock !== null || menu?.layer === "mid") &&
      (!hoverBlock ||
        hoverBlock.pos === selectionBlock?.pos ||
        menu?.layer === "mid")
        ? selectionMidBlocks.filter(
            (item) =>
              item.pos !== handleBlock?.pos &&
              item.pos !== innerHandleBlock?.pos,
          )
        : [];
    const contextual =
      Boolean(contextualKey) ||
      editor.isActive("callout") ||
      editor.isActive("attachment") ||
      editor.isActive("snippetRef") ||
      editor.isActive("mathBlock") ||
      editor.isActive("mermaidBlock") ||
      editor.isActive("tab") ||
      editor.isActive("details");

    const hint =
      emptyHint ??
      (locale?.toLowerCase().startsWith("en")
        ? "Start writing, or type “/” to insert content…"
        : defaultEmptyHint);
    const bodyStyle = { "--kdoc-empty-hint": JSON.stringify(hint) } as
      CSSProperties | undefined;

    return (
      <div
        className={className}
        ref={setRootNode}
        data-kdoc-editor=""
        data-editor-mode={mode}
        data-can-annotate={canAnnotate ? "true" : undefined}
      >
        {!disabled && chromeOptions.blockRail && (
          <NestedBlockHandles
            editor={editor}
            outerBlock={handleBlock}
            outerVisible={handleVisible}
            midBlocks={midHandleBlocks}
            innerBlock={innerHandleBlock}
            innerVisible={innerHandleVisible}
            activeMenuLayer={menu?.layer ?? null}
            activeMenuMode={menu?.kind ?? null}
            activeMenuPos={menu?.blockPos ?? null}
            dragEnabled={chromeOptions.drag}
            onToggleMenu={(layer, targetMode, block) =>
              menu?.kind === targetMode &&
              menu.layer === layer &&
              menu.blockPos === block.pos
                ? closeMenu()
                : openMenuAt(layer, targetMode, block)
            }
          />
        )}
        {!disabled &&
          chromeOptions.blockMenu &&
          contextual &&
          selectionVisible &&
          selectionBlock && (
            <div
              className="block-toolbar"
              role="toolbar"
              aria-label="当前块设置"
              style={{
                top: selectionBlock.top - 6,
                left: selectionBlock.left,
              }}
            >
              {editor.isActive("callout") && (
                <div className="text-xs">
                  <label className="flex items-center gap-1.5">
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
                        <SelectItem value="tip">
                          {uiLabels.callouts.tip}
                        </SelectItem>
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
              {editor.isActive("attachment") && (
                <div
                  className="flex items-center space-x-2 text-xs"
                  data-testid="attachment-toolbar"
                >
                  <span className="font-semibold text-slate-700">
                    附件 Asset:
                  </span>
                  <span className="font-mono text-slate-500">
                    {editor.getAttributes("attachment").assetId}
                  </span>
                  <IconButton
                    icon="download"
                    label="下载"
                    title="下载素材当前版本字节（P2-T026）"
                    onClick={() => {
                      const attrs = editor.getAttributes("attachment");
                      if (typeof attrs.assetId === "string" && attrs.assetId)
                        callbacksRef.current.onDownloadAttachment?.(
                          attrs.assetId,
                        );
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
                  <span className="text-slate-400">
                    显示素材最新版本（重开后口径）
                  </span>
                </div>
              )}
              {editor.isActive("tab") && (
                <div
                  className="flex items-center gap-2 text-xs"
                  data-testid="tab-toolbar"
                >
                  <span className="font-semibold text-slate-700">标签页</span>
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
              {editor.isActive("details") && (
                <div
                  className="flex items-center gap-2 text-xs"
                  data-testid="details-toolbar"
                >
                  <span className="font-semibold text-slate-700">折叠块</span>
                  <DetailsSummaryField editor={editor} />
                </div>
              )}
              {editor.isActive("mathBlock") &&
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
                      className="flex items-center gap-2 text-xs"
                      data-testid="math-block-toolbar"
                    >
                      <span className="font-semibold text-slate-700">
                        LaTeX 公式
                      </span>
                      <div className="flex items-center gap-0.5 rounded-md border border-border p-0.5">
                        {(["left", "center", "right"] as const).map((align) => (
                          <Button
                            key={align}
                            type="button"
                            size="icon-xs"
                            variant={
                              currentAlign === align ? "secondary" : "ghost"
                            }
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
                            typeof attrs.latex !== "string" ||
                            !attrs.latex.trim()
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
              {editor.isActive("mermaidBlock") &&
                (() => {
                  const attrs = editor.getAttributes("mermaidBlock");
                  const currentAlign =
                    attrs.align === "left" ||
                    attrs.align === "center" ||
                    attrs.align === "right"
                      ? attrs.align
                      : "center";
                  return (
                    <div
                      className="flex items-center gap-2 text-xs"
                      data-testid="mermaid-block-toolbar"
                    >
                      <span className="font-semibold text-slate-700">
                        Mermaid 图表
                      </span>
                      <div className="flex items-center gap-0.5 rounded-md border border-border p-0.5">
                        {(["left", "center", "right"] as const).map((align) => (
                          <Button
                            key={align}
                            type="button"
                            size="icon-xs"
                            variant={
                              currentAlign === align ? "secondary" : "ghost"
                            }
                            aria-pressed={currentAlign === align}
                            aria-label={
                              align === "left"
                                ? "图表左对齐"
                                : align === "center"
                                  ? "图表居中"
                                  : "图表右对齐"
                            }
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() =>
                              editor.commands.updateAttributes("mermaidBlock", {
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
                                  `.tiptap .kdoc-mermaid-block[data-block-id="${id}"]`,
                                )
                              : null;
                          el?.dispatchEvent(
                            new CustomEvent("start-edit-mermaid"),
                          );
                        }}
                      >
                        编辑源码
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => convertBlockTo("codeBlock")}
                      >
                        转为代码块
                      </Button>
                    </div>
                  );
                })()}
              {editor.isActive("snippetRef") && (
                <div className="flex items-center space-x-2 text-xs">
                  <span className="font-semibold text-slate-700">
                    复用片段:
                  </span>
                  <span className="font-mono text-slate-500">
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
                        <label className="text-slate-600 ml-1 flex items-center gap-1">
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
                      <span className="text-slate-400">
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
                  editor.isActive("mermaidBlock") ||
                  editor.isActive("snippetRef")) && (
                  <div className="ml-auto flex items-center pl-2">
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
            </div>
          )}
        {menu && !disabled && chromeOptions.blockMenu && (
          <BlockHandleMenu
            mode={menu.kind}
            menuRef={menuRef}
            anchor={
              menuAnchor && placedMenu
                ? {
                    ...menuAnchor,
                    top: placedMenu.top,
                    left: placedMenu.left,
                  }
                : menuAnchor
            }
            scrollMaxHeight={placedMenu?.scrollMaxHeight}
            insertItems={menuFilteredItems}
            convertible={isConvertibleBlock(currentBlock()?.type.name ?? "")}
            allowedConvertTargets={allowedConvertTargets}
            isCurrentConvertTarget={isCurrentConvertTarget}
            formattable={blockFormattable()}
            currentAlign={currentAlign()}
            currentIndent={currentIndent()}
            tableControls={tableMenuControls()}
            canMoveUp={canMoveUp}
            canMoveDown={canMoveDown}
            aiEnabled={
              aiEnabled &&
              (menu.kind === "insert" ||
                supportsBlockAiMenu(currentBlock()?.type.name))
            }
            canAnnotate={canAnnotate}
            onOpenAi={() => {
              const targetMode: AiTriggerMode =
                menu.kind === "insert" ? "insert" : "block";
              openAiSession(targetMode, {
                blockPos: menu.blockPos,
                coords: menuAnchor
                  ? { top: menuAnchor.top, left: menuAnchor.left }
                  : undefined,
              });
            }}
            onAnnotateBlock={() => {
              const pos = menu.blockPos;
              closeMenu(false);
              triggerBlockAnnotation(pos, "block_menu");
            }}
            onClose={closeMenu}
            onInsert={(kind, forceAfter, placement) =>
              insert(kind, menu.blockPos, placement ?? forceAfter)
            }
            onInsertTable={(rows, cols, forceAfter, placement) => {
              const targetPos = insertAnchorPos(menu.blockPos);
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
                placement ?? forceAfter,
              );
              closeMenu();
            }}
            onConvert={convertBlockTo}
            onAlign={applyBlockAlign}
            onIndent={adjustBlockIndent}
            onCut={() => blockAction("cut")}
            onCopy={() => blockAction("copy")}
            onDuplicate={() => blockAction("duplicate")}
            onMoveUp={() => blockAction("up")}
            onMoveDown={() => blockAction("down")}
            onCopyLink={() => copyBlockLink()}
            onDelete={() => blockAction("delete")}
          />
        )}
        {slash?.open &&
          !disabled &&
          chromeOptions.slashMenu &&
          slashAnchor &&
          activeSlashCtx &&
          (() => {
            const slashStyle: CSSProperties = {
              top: placedSlash?.top ?? slashAnchor.top,
              left: placedSlash?.left ?? slashAnchor.left,
              ...(placedSlash?.maxHeight !== undefined
                ? { maxHeight: placedSlash.maxHeight }
                : {}),
            };
            if (activeSlashItems.length === 0)
              return (
                <div
                  className="editor-menu"
                  ref={slashMenuRef}
                  data-testid="slash-menu"
                  style={slashStyle}
                >
                  <span className="text-slate-400 text-xs px-1 py-0.5">
                    无匹配的插入项（Esc 关闭）
                  </span>
                </div>
              );
            const index = Math.min(slash.index, activeSlashItems.length - 1);
            return (
              <div
                className="editor-menu slash-menu"
                ref={slashMenuRef}
                role="listbox"
                aria-label="斜杠插入面板"
                data-testid="slash-menu"
                data-slash-query={activeSlashCtx.query}
                style={slashStyle}
              >
                {activeSlashItems.map((item, i) => (
                  <Button
                    key={item.kind}
                    variant="ghost"
                    role="option"
                    aria-selected={i === index}
                    className={i === index ? "is-active" : undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => slashInsertRef.current(item.kind)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            );
          })()}
        {!disabled && chromeOptions.blockMenu && (
          <TableInsertGuide
            editor={editor}
            editorElement={stageOf(rootRef.current)}
            onCopyBlockLink={copyBlockLink}
          />
        )}
        {tablePicker && !disabled && (
          <div
            className="absolute z-50"
            style={{ top: tablePicker.top, left: tablePicker.left }}
          >
            <TableGridPicker
              onSelect={(rows, cols) => {
                const targetPos = insertAnchorPos(tablePicker.anchorPos);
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
                  tablePicker.placement ?? false,
                );
                setTablePicker(null);
                closeMenu();
              }}
              onClose={() => setTablePicker(null)}
            />
          </div>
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
          <div
            role="status"
            className="text-xs text-slate-600 bg-slate-100 px-2 py-1 rounded mt-2"
          >
            {notice}
          </div>
        )}
        {bubbleMounted &&
          chromeOptions.selectionBubble &&
          (() => {
            const sel = editor.state.selection;
            const view = bubbleView(sel, editor.isActive("table"), {
              editable: !disabled,
              canAnnotate,
            });
            const bubbleContext = view.context;
            const inlineMarks = view.inlineMarks;
            const labels = {
              text: "文本格式",
              table: "表格操作",
              image: "图片操作",
              attachment: "附件操作",
              annotation: "添加批注",
            } as const;
            const attrsOf = () => {
              const node = sel instanceof NodeSelection ? sel.node : null;
              return {
                id: node?.attrs?.id,
                assetId: node?.attrs?.assetId,
                altText: node?.attrs?.altText,
                align: node?.attrs?.align,
              };
            };
            const deleteBlock = () => blockAction("delete");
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
                color:
                  typeof attrs.color === "string"
                    ? attrs.color
                    : highlightColor,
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
            const applyTextStyle = (
              patch: {
                color?: string | null;
                fontSize?: number | null;
              },
              options: { focus?: boolean } = {},
            ) => {
              const current = textStyleNow();
              const next: Record<string, unknown> = {
                ...(typeof current.color === "string"
                  ? { color: current.color }
                  : {}),
                ...(typeof current.fontSize === "number"
                  ? { fontSize: current.fontSize }
                  : {}),
                ...patch,
              };
              for (const key of Object.keys(next))
                if (next[key] === null) delete next[key];
              const chain = editor.chain();
              if (options.focus !== false) chain.focus();
              if (Object.keys(next).length === 0)
                chain.unsetMark("textStyle").run();
              else chain.setMark("textStyle", next).run();
            };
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
                    onClick={() =>
                      editor.chain().focus().toggleMark(mark).run()
                    }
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
                      documentLinkRange.occurrenceId
                        ? "更换文档链接"
                        : "插入文档链接"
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
                    applyTextStyle({ color: hex }, { focus: false })
                  }
                  highlight={{
                    active: editor.isActive("highlight"),
                    ...currentHighlight(),
                    onColor: setHighlight,
                    onOpacity: (opacity) => {
                      const current = currentHighlight();
                      setHighlight(current.color, opacity);
                    },
                    onToggle: () =>
                      editor.chain().toggleMark("highlight").run(),
                    onClear: () => editor.chain().unsetMark("highlight").run(),
                  }}
                  onOpenChange={setColorPickerOpen}
                />
                <Select
                  value={currentFontSize() || "default"}
                  onOpenChange={(open) => setColorPickerOpen(open)}
                  onValueChange={(value) =>
                    applyTextStyle({
                      fontSize: value === "default" ? null : Number(value),
                    })
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="字号"
                    className="editor-bubble-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="min-w-[var(--radix-select-trigger-width)]">
                    <SelectItem value="default">默认字号</SelectItem>
                    {fontSizeOptions.map((size) => (
                      <SelectItem key={size} value={String(size)}>
                        {size}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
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
                      onClick={() =>
                        editor.chain().focus().unsetMark("link").run()
                      }
                    />
                    <IconButton
                      icon="copy"
                      label="复制链接"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const href = String(
                          editor.getAttributes("link").href ?? "",
                        );
                        void navigator.clipboard
                          ?.writeText(href)
                          .catch(() => {});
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
                      onClick={() => openAiSession("selection")}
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
                      onClick={() =>
                        triggerSelectionAnnotation("selection_bubble")
                      }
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
                data-inline-marks={inlineMarks ? "true" : "false"}
                style={{ top: bubbleAnchor?.top ?? 0, left: 0 }}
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
                onBlur={(e) => {
                  const next = e.relatedTarget as Node | null;
                  if (
                    next &&
                    (bubbleRef.current?.contains(next) ||
                      stageOf(rootRef.current)?.contains(next))
                  )
                    return;
                  setEditorFocused(false);
                }}
              >
                {view.annotationOnly && canAnnotate && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="editor-bubble-comment-btn"
                    data-testid="bubble-annotation-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      triggerSelectionAnnotation("selection_bubble")
                    }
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
                      <div className="editor-floating-toolbar flex items-center space-x-1 py-1 px-2 bg-white border rounded-lg select-none z-30 whitespace-nowrap">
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
                            const { state } = editor;
                            const { selection: currentSelection } = state;
                            let dispatched = false;
                            if (
                              currentSelection instanceof NodeSelection &&
                              currentSelection.node.type.name === "image"
                            ) {
                              const nodeDOM = editor.view.nodeDOM(
                                currentSelection.from,
                              ) as HTMLElement | null;
                              if (nodeDOM) {
                                nodeDOM.dispatchEvent(
                                  new CustomEvent("start-edit-caption"),
                                );
                                dispatched = true;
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
                        <span className="w-px h-4 bg-slate-200 mx-0.5" />
                        <div
                          className="flex items-center space-x-0.5 bg-slate-100/90 p-0.5 rounded-lg"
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
                              className={`w-6 h-6 flex items-center justify-center rounded-md text-xs transition-colors cursor-pointer ${
                                current === align
                                  ? "bg-card text-primary shadow-sm font-semibold"
                                  : "text-muted-foreground hover:text-foreground"
                              }`}
                              onClick={() =>
                                editor.commands.updateAttributes("image", {
                                  align: imageAlignAttr(align),
                                })
                              }
                            >
                              <EditorIcon name={`align-${align}`} size={14} />
                            </Button>
                          ))}
                        </div>
                        <span className="w-px h-4 bg-border mx-0.5" />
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
                            void navigator.clipboard.writeText(url).then(() => {
                              setNotice("图片链接已复制到剪贴板");
                              setTimeout(() => setNotice(""), 2500);
                            });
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
                              blockId:
                                typeof attrs.id === "string" ? attrs.id : null,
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
                                triggerBlockAnnotation(
                                  attrs.id,
                                  "image_bubble",
                                );
                              }
                            }}
                          />
                        )}
                        <IconButton
                          icon="trash"
                          label="删除图片"
                          tone="danger"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={deleteBlock}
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
                              blockId:
                                typeof attrs.id === "string" ? attrs.id : null,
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
                                triggerBlockAnnotation(
                                  attrs.id,
                                  "attachment_bubble",
                                );
                              }
                            }}
                          />
                        )}
                        <IconButton
                          icon="trash"
                          label="删除"
                          tone="danger"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={deleteBlock}
                        />
                      </>
                    );
                  })()}
              </div>
            );
          })()}
        {aiSession && aiEnabled && aiAssistant && (
          <AiAuthoringPanel
            assistant={aiAssistant}
            anchor={aiSession.anchor}
            restriction={restriction}
            initialAction={aiSession.initialAction}
            styleAnchor={aiSession.styleAnchor}
            onLiveStreamChange={(live) => {
              setAiLiveStream(
                editor,
                live
                  ? {
                      anchor: aiSession.anchor,
                      text: live.text,
                      streaming: live.streaming,
                    }
                  : null,
              );
              if (live?.streaming && !editor.isDestroyed && editor.view) {
                const caret = editor.view.dom.querySelector<HTMLElement>(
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
          className="editor-body"
          data-empty={editor.isEmpty ? "true" : undefined}
          style={bodyStyle}
          onClickCapture={previewNavigate}
        >
          <EditorContent editor={editor} />
        </div>
        {/* 编辑态 documentLink 文字链接的目标预览浮层（预览态为直接跳转）。 */}
        {linkPreview && (
          <LinkPreviewPopover
            trigger={linkPreview.trigger}
            documentId={linkPreview.documentId}
            blockId={linkPreview.blockId}
            occurrenceId={linkPreview.occurrenceId}
            host={previewHost}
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
                void runImageUploads(Array.from(files), anchor, placement);
              }
              e.target.value = "";
            }}
          />
        )}
        {linkOpen &&
          (() => {
            const currentHref = String(editor.getAttributes("link").href ?? "");
            const linkHeadings = extractDocumentToc(editor.state.doc).filter(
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
                  className="flex min-h-0 flex-1 flex-col overflow-hidden"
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
                      editor.chain().focus().setMark("link", { href }).run();
                      setLinkError("");
                      setLinkOpen(false);
                    } else {
                      setLinkError("链接仅支持 http、https、mailto 与块锚点");
                    }
                  }}
                >
                  <DialogBody>
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="kdoc-insert-link-href">链接地址</Label>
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
                          <p
                            role="alert"
                            className="text-xs text-destructive-surface-foreground"
                          >
                            {linkError}
                          </p>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            {linkHeadings.length > 0
                              ? "输入外部网页（http/https）、邮件地址（mailto:），或直接点击下方本页章节。"
                              : "输入外部网页（http/https）或邮件地址（mailto:）。"}
                          </p>
                        )}
                      </div>
                      {linkHeadings.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          <div className="text-xs font-medium text-muted-foreground">
                            本页章节（点击直接链接）
                          </div>
                          <div className="max-h-40 overflow-y-auto rounded-md border border-border p-1 space-y-0.5">
                            {linkHeadings.map((item) => {
                              const active = currentHref === `#${item.blockId}`;
                              return (
                                <Button
                                  key={item.id}
                                  type="button"
                                  variant={active ? "secondary" : "ghost"}
                                  size="sm"
                                  className="h-auto w-full justify-start break-words px-2 py-1 text-left text-xs font-normal"
                                  style={{
                                    paddingInlineStart: 8 + item.depth * 12,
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
                                  <span className="min-w-0 truncate">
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
                  if (!uploadRef.current) throw new Error("未配置图片上传");
                  const res = await fetch(dataUrl);
                  const blob = await res.blob();
                  const file = new File([blob], "cropped-image.png", {
                    type: "image/png",
                  });
                  const uploaded = await uploadRef.current(file);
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
                  if (targetPos !== null && targetAttrs) {
                    const nextAttrs: Record<string, unknown> = {
                      ...(targetAttrs as Record<string, unknown>),
                      assetId: uploaded.assetId,
                    };
                    delete nextAttrs.width;
                    delete nextAttrs.height;
                    const tr = editor.state.tr.setNodeMarkup(
                      targetPos,
                      undefined,
                      nextAttrs,
                    );
                    try {
                      tr.setSelection(NodeSelection.create(tr.doc, targetPos));
                    } catch {
                      /* ignore */
                    }
                    editor.view.dispatch(tr);
                  } else {
                    editor.commands.updateAttributes("image", {
                      assetId: uploaded.assetId,
                      width: null,
                      height: null,
                    });
                  }
                  imageDisplay.current.record.pin(
                    cropTarget.blockId,
                    uploaded.assetId,
                    uploaded.assetVersion,
                  );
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
      </div>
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
  if (editor.isActive("mermaidBlock")) {
    const attrs = editor.getAttributes("mermaidBlock");
    parts.push(
      `mermaidBlock:${String(attrs.id ?? "")}:${String(attrs.align ?? "")}`,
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
  return parts.join("|");
}

/**
 * 2026-11-23 / 2026-11-26：标签页（tab.label）与折叠块（details.summary）
 * 标题编辑共用的受控输入。输入框保持本地态，失焦/回车才写回 attrs——避免
 * IME 组字期间每敲一个字都产生一个编辑器事务。选区切换到其他节点或外部撤销
 * 变更属性时通过 effect 同步（不按 nodeId 换 key，避免重渲染丢焦点）。
 */
function BlockAttrTextField({
  editor,
  nodeName,
  attrName,
  ariaLabel,
  placeholder,
  maxLength = 80,
  className = "h-7 w-36",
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
      className="h-7 w-36"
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
      className="h-7 w-44"
    />
  );
}
