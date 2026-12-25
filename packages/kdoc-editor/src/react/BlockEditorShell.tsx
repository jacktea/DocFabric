import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import type { Editor, JSONContent } from "@tiptap/core";
import { Button } from "./chrome/EditorPrimitives.tsx";
import { isEventInsideNode } from "../core/domRoot.ts";
import {
  NodeSelection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  blockFoldKey,
  blockPosAtY,
  canEditBlockAt,
  canFoldNodeAt,
  collectCollapsedFoldAnchors,
  computeFloatingMenuPlacement,
  computeInitialTableColumnWidths,
  computeScrollIntoViewTop,
  createColumnsContent,
  createTableContent,
  EDITOR_VISIBILITY_SYNC_EVENT,
  filterInsertItemsForPos,
  filterSlashItems,
  HANDLE_SIZE,
  isBasicEditableBlockType,
  isCellSelection,
  isDomNodeVisibleInEditor,
  isNodeFolded,
  listItemPosAtPoint,
  measureBlock,
  measureContainerBlock,
  measureFoldAnchor,
  measureListItemLineOffset,
  measureNestedSubBlock,
  moveSlashIndex,
  nestedSubBlockPosAtPoint,
  resolveBlockPermissionAt,
  safeNodeAt,
  sameBlock,
  sameNestedBlock,
  sameNestedBlockList,
  selectionAncestorContainerPositions,
  selectionBlockPos,
  selectionDeepestBlockPos,
  selectionSubBlockPos,
  setInsertAnchorHighlight,
  shouldOpenSlashOnKey,
  slashContextAtCursor,
  slashInsertTarget,
  subscribeBlockPermissionSync,
  toggleFoldAt,
  type BlockBox,
  type BlockInsertPlacement,
  type EditorBlockRestriction,
  type FloatingViewportBounds,
  type FoldAnchorBox,
  type NestedBlockBox,
} from "../core/index.ts";
import { documentLinkSelection } from "../core/documentLinks.ts";
import {
  NestedBlockHandles,
  type HandleLayer,
} from "./chrome/NestedBlockHandles.tsx";
import { TableGridPicker } from "./chrome/TableGridPicker.tsx";
import { ColumnsCountPicker } from "./chrome/ColumnsCountPicker.tsx";
import { TableInsertGuide } from "./chrome/TableInsertGuide.tsx";

export interface BlockMenuRenderParams {
  kind: "insert" | "block";
  blockPos: number;
  layer: HandleLayer;
  menuRef: RefObject<HTMLDivElement | null>;
  anchor: { top: number; left: number; flipTop: number } | null;
  scrollMaxHeight?: number;
  menuFilteredItems: (readonly [string, string])[];
  onClose: (focusEditor?: boolean) => void;
  onOpenAi: (coords?: { top: number; left: number }) => void;
  onInsertTable: (
    rows: number,
    cols: number,
    forceAfter: boolean,
    placement?: BlockInsertPlacement,
  ) => void;
  onInsertColumns: (
    cols: number,
    forceAfter: boolean,
    placement?: BlockInsertPlacement,
  ) => void;
}

export interface HoverToolbarTarget {
  kind: "image" | "mermaidBlock";
  pos: number;
  blockId: string;
  anchor: {
    top: number;
    bottom: number;
    left: number;
    blockLeft: number;
    tableLeft?: number;
  };
}

export interface SelectionBubbleRenderParams {
  bubbleRef: RefObject<HTMLDivElement | null>;
  bubbleAnchor: {
    top: number;
    bottom: number;
    left: number;
    tableLeft?: number;
  };
  bubbleIdle: boolean;
  hoveredMedia?: { kind: "image" | "mermaidBlock"; pos: number } | null;
  onToolbarMouseEnter?: () => void;
  onToolbarMouseLeave?: () => void;
  onBlurOutside: (next: Node | null) => void;
}

export interface BlockEditorShellProps {
  editor: Editor;
  rootRef: RefObject<HTMLDivElement | null>;
  disabled: boolean;
  editable: boolean;
  preview: boolean;
  canAnnotate: boolean;
  aiEnabled: boolean;
  restriction?: EditorBlockRestriction;
  menuItems: readonly (readonly [string, string])[];
  chrome: {
    blockRail: boolean;
    blockMenu: boolean;
    blockToolbar: boolean;
    tableGuide: boolean;
    slashMenu: boolean;
    selectionBubble: boolean;
    drag: boolean;
  };
  bubbleFocusHold: boolean;
  hasDocumentLinkRequest: boolean;
  contextual: boolean;
  onInsertKind: (
    kind: string,
    anchor?: number | null,
    placement?: boolean | BlockInsertPlacement,
  ) => void;
  onInsertBlockAt: (
    pos: number,
    content: JSONContent,
    placement?: boolean | BlockInsertPlacement,
  ) => void;
  onOpenInlineMathAtSelection: () => void;
  onOpenAiFromSlash: (
    blockPos: number,
    coords?: { top: number; left: number },
  ) => void;
  onOpenAiFromMenu: (
    mode: "insert" | "block",
    blockPos: number,
    coords?: { top: number; left: number },
  ) => void;
  onCopyBlockLink: (blockId?: string) => void;
  availableTableWidth: (anchorPos?: number | null) => number | undefined;
  renderContextualToolbar: () => ReactNode;
  renderBlockMenu: (params: BlockMenuRenderParams) => ReactNode;
  renderSelectionBubble: (params: SelectionBubbleRenderParams) => ReactNode;
  /** KdocEditor 回调桥梁：斜杠按键与弹层状态联动。 */
  keyHandlerRef?: MutableRefObject<
    (view: EditorView, event: KeyboardEvent) => boolean
  >;
  closeOverlaysRef?: MutableRefObject<(() => void) | null>;
  openTablePickerRef?: MutableRefObject<
    | ((
        anchor?: number | null,
        placement?: boolean | BlockInsertPlacement,
      ) => boolean)
    | null
  >;
  openColumnsPickerRef?: MutableRefObject<
    | ((
        anchor?: number | null,
        placement?: boolean | BlockInsertPlacement,
      ) => boolean)
    | null
  >;
  /** 独立包裹正文时使用；在 KdocEditor 中由稳定宿主渲染正文。 */
  children?: ReactNode;
}

const stageOf = (el: HTMLElement | null) =>
  el?.closest<HTMLElement>(".editor-page") ?? el;

const LIST_CONTAINER_SET = new Set(["bulletList", "orderedList", "taskList"]);

function isDirectListChild(
  editor: Editor,
  listPos: number,
  itemPos: number | null,
): boolean {
  if (itemPos === null || itemPos <= listPos) return false;
  const listNode = safeNodeAt(editor.state.doc, listPos);
  if (!listNode || !LIST_CONTAINER_SET.has(listNode.type.name)) return false;
  return (
    itemPos < listPos + listNode.nodeSize &&
    (() => {
      try {
        const $pos = editor.state.doc.resolve(itemPos);
        return $pos.depth >= 1 && $pos.before($pos.depth) === listPos;
      } catch {
        return false;
      }
    })()
  );
}

function sameFoldAnchor(
  a: FoldAnchorBox | null,
  b: FoldAnchorBox | null,
): boolean {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.pos === b.pos &&
      a.kind === b.kind &&
      a.top === b.top &&
      a.left === b.left &&
      a.line === b.line)
  );
}

function sameFoldAnchors(
  a: readonly FoldAnchorBox[],
  b: readonly FoldAnchorBox[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!sameFoldAnchor(a[i]!, b[i]!)) return false;
  }
  return true;
}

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

const HOVER_TOOLBAR_LEAVE_DELAY_MS = 180;

function resolveMediaBlockPosFromDom(
  editor: Editor,
  blockEl: HTMLElement,
  expectedType: "image" | "mermaidBlock",
): number | null {
  try {
    const raw = editor.view.posAtDOM(blockEl, 0);
    for (const candidate of [raw, raw - 1]) {
      if (candidate >= 0 && candidate < editor.state.doc.content.size) {
        const node = safeNodeAt(editor.state.doc, candidate);
        if (node?.type.name === expectedType) {
          const dom = editor.view.nodeDOM(candidate);
          if (
            dom === blockEl ||
            (dom instanceof HTMLElement && dom.contains(blockEl))
          ) {
            return candidate;
          }
        }
      }
    }
  } catch {
    // fall through to descendant scan
  }
  const blockId = blockEl.getAttribute("data-block-id");
  let found: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name !== expectedType) return true;
    try {
      const dom = editor.view.nodeDOM(pos);
      if (dom === blockEl) {
        found = pos;
        return false;
      }
    } catch {
      // ignore transient nodeDOM mismatch
    }
    if (blockId && node.attrs?.id === blockId) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}

function measureMediaBlockAnchor(
  editor: Editor,
  page: HTMLElement,
  pos: number,
  kind: "image" | "mermaidBlock",
): HoverToolbarTarget | null {
  const node = safeNodeAt(editor.state.doc, pos);
  if (!node || node.type.name !== kind) return null;
  try {
    const nodeDOM = editor.view.nodeDOM(pos);
    if (!(nodeDOM instanceof HTMLElement)) return null;
    if (!isDomNodeVisibleInEditor(nodeDOM, page)) return null;
    const pageRect = page.getBoundingClientRect();
    const targetDOM =
      kind === "image"
        ? (nodeDOM.querySelector<HTMLElement>(".image-figure") ?? nodeDOM)
        : nodeDOM;
    const rect = targetDOM.getBoundingClientRect();
    const nodeRect = nodeDOM.getBoundingClientRect();
    const tableDOM = nodeDOM.closest("table");
    if (tableDOM && !isDomNodeVisibleInEditor(tableDOM, page)) return null;
    const top = Math.round((rect.top - pageRect.top) * 10) / 10;
    const bottom = Math.round((rect.bottom - pageRect.top) * 10) / 10;
    const left =
      Math.round(((rect.left + rect.right) / 2 - pageRect.left) * 10) / 10;
    const blockLeft = Math.round((nodeRect.left - pageRect.left) * 10) / 10;
    const tableLeft = tableDOM
      ? Math.round(
          (tableDOM.getBoundingClientRect().left - pageRect.left) * 10,
        ) / 10
      : undefined;
    return {
      kind,
      pos,
      blockId: typeof node.attrs?.id === "string" ? node.attrs.id : "",
      anchor: {
        top,
        bottom,
        left,
        blockLeft,
        ...(tableLeft !== undefined ? { tableLeft } : {}),
      },
    };
  } catch {
    return null;
  }
}

function sameHoverMediaTarget(
  a: HoverToolbarTarget | null,
  b: HoverToolbarTarget | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.pos === b.pos &&
    a.blockId === b.blockId &&
    a.anchor.top === b.anchor.top &&
    a.anchor.bottom === b.anchor.bottom &&
    a.anchor.left === b.anchor.left &&
    a.anchor.blockLeft === b.anchor.blockLeft &&
    a.anchor.tableLeft === b.anchor.tableLeft
  );
}

/**
 * 现代块式编辑外壳（P2-T134 从 KdocEditor 拆分）：
 * 承载内外双轨块手柄、拖拽排序、斜杠命令面板、选区气泡、表格插入辅助线与
 * 块上下文浮层。
 */
const CONTEXT_TOOLBAR_NODE_TYPES: ReadonlySet<string> = new Set([
  "callout",
  "attachment",
  "snippetRef",
  "mathBlock",
  "tabs",
  "details",
  "columns",
]);

function selectionContextToolbarBlockPos(
  state: Editor["state"],
): number | null {
  const sel = state.selection;
  if (
    sel instanceof NodeSelection &&
    CONTEXT_TOOLBAR_NODE_TYPES.has(sel.node.type.name)
  ) {
    return sel.from;
  }
  const { $from } = sel;
  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    if (CONTEXT_TOOLBAR_NODE_TYPES.has($from.node(depth).type.name)) {
      return $from.before(depth);
    }
  }
  return null;
}

export function BlockEditorShell({
  editor,
  rootRef,
  disabled,
  editable,
  preview,
  canAnnotate,
  aiEnabled,
  restriction,
  menuItems,
  chrome,
  bubbleFocusHold,
  hasDocumentLinkRequest,
  contextual,
  onInsertKind,
  onInsertBlockAt,
  onOpenInlineMathAtSelection,
  onOpenAiFromSlash,
  onOpenAiFromMenu,
  onCopyBlockLink,
  availableTableWidth,
  renderContextualToolbar,
  renderBlockMenu,
  renderSelectionBubble,
  keyHandlerRef,
  closeOverlaysRef,
  openTablePickerRef,
  openColumnsPickerRef,
  children,
}: BlockEditorShellProps) {
  const [menu, setMenu] = useState<{
    kind: "insert" | "block";
    blockPos: number;
    layer: HandleLayer;
  } | null>(null);
  const [selection, setSelection] = useState(
    () => !editor.state.selection.empty,
  );
  const [selectionVisible, setSelectionVisible] = useState(true);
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
  const [floatingPicker, setFloatingPicker] = useState<{
    kind: "table" | "columns";
    top: number;
    left: number;
    anchorPos?: number | null;
    placement?: BlockInsertPlacement;
  } | null>(null);
  const floatingPickerRef = useRef<HTMLDivElement>(null);
  const [hoverBlock, setHoverBlock] = useState<BlockBox | null>(null);
  const hoverBlockRef = useRef<BlockBox | null>(null);
  hoverBlockRef.current = hoverBlock;
  const [selectionBlock, setSelectionBlock] = useState<BlockBox | null>(null);
  const selectionBlockRef = useRef<BlockBox | null>(null);
  selectionBlockRef.current = selectionBlock;
  const [contextToolbarBlock, setContextToolbarBlock] =
    useState<BlockBox | null>(null);
  const [hoverSubBlock, setHoverSubBlock] = useState<NestedBlockBox | null>(
    null,
  );
  const hoverSubBlockRef = useRef<NestedBlockBox | null>(null);
  hoverSubBlockRef.current = hoverSubBlock;
  const [hoverListItemPos, setHoverListItemPos] = useState<number | null>(null);
  const [collapsedFoldAnchors, setCollapsedFoldAnchors] = useState<
    FoldAnchorBox[]
  >([]);
  const collapsedFoldAnchorsRef = useRef<FoldAnchorBox[]>([]);
  collapsedFoldAnchorsRef.current = collapsedFoldAnchors;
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
    tableLeft?: number;
  } | null>(null);
  const [hoverMediaTarget, setHoverMediaTarget] =
    useState<HoverToolbarTarget | null>(null);
  const hoverMediaTargetRef = useRef<HoverToolbarTarget | null>(null);
  hoverMediaTargetRef.current = hoverMediaTarget;
  const hoverMediaLeaveTimerRef = useRef<number | null>(null);
  const pointerInsideToolbarRef = useRef(false);
  const clearHoverMediaLeaveTimer = useCallback(() => {
    if (hoverMediaLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverMediaLeaveTimerRef.current);
      hoverMediaLeaveTimerRef.current = null;
    }
  }, []);
  const clearHoverMediaNow = useCallback(() => {
    clearHoverMediaLeaveTimer();
    pointerInsideToolbarRef.current = false;
    setHoverMediaTarget((prev) => (prev === null ? prev : null));
  }, [clearHoverMediaLeaveTimer]);
  const scheduleHoverMediaClear = useCallback(() => {
    if (hoverMediaLeaveTimerRef.current !== null) return;
    hoverMediaLeaveTimerRef.current = window.setTimeout(() => {
      hoverMediaLeaveTimerRef.current = null;
      if (pointerInsideToolbarRef.current) return;
      setHoverMediaTarget((prev) => (prev === null ? prev : null));
    }, HOVER_TOOLBAR_LEAVE_DELAY_MS);
  }, []);
  const onHoverToolbarMouseEnter = useCallback(() => {
    pointerInsideToolbarRef.current = true;
    clearHoverMediaLeaveTimer();
  }, [clearHoverMediaLeaveTimer]);
  const onHoverToolbarMouseLeave = useCallback(() => {
    pointerInsideToolbarRef.current = false;
    scheduleHoverMediaClear();
  }, [scheduleHoverMediaClear]);
  useEffect(() => clearHoverMediaLeaveTimer, [clearHoverMediaLeaveTimer]);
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
  const floatingFrameRef = useRef(0);
  const canAnnotateRef = useRef(canAnnotate);
  canAnnotateRef.current = canAnnotate;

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
              : kind === "columns"
                ? {
                    keywords:
                      "columns layout grid two three fenlan 分栏 多栏 并排 布局",
                  }
                : {}),
    }));
    return aiEnabled
      ? [{ kind: "ai", label: "AI 写作 · 起草 / 续写 / 结构化" }, ...base]
      : base;
  }, [menuItems, aiEnabled]);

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

  const syncFloating = useCallback(
    (e: Editor) => {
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
      const ctxPos = selectionContextToolbarBlockPos(e.state);
      const nextCtxBlock =
        ctxPos === null ? null : measureBlock(e, page, ctxPos);
      setContextToolbarBlock((prev) =>
        sameBlock(prev, nextCtxBlock) ? prev : nextCtxBlock,
      );
      const nextCollapsed = collectCollapsedFoldAnchors(e, page);
      if (!sameFoldAnchors(collapsedFoldAnchorsRef.current, nextCollapsed)) {
        setCollapsedFoldAnchors(nextCollapsed);
      }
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
          name !== "mermaidBlock" &&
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
        const start = e.view.coordsAtPos(sel.from);
        // side=-1：选区终点包含软换行行末字符时，默认 side=1 会取到下一行行首，
        // 使 sameLine 误判并按整段居中，气泡相对选区明显左偏。取前一个字符的
        // 坐标可稳定落在选区真正结束的视觉行上。
        const end = e.view.coordsAtPos(sel.to, -1);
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
        // 表格内文本选区使用普通文本气泡：只保留隐藏容器（折叠 details/切页
        // tabs）的可见性守卫，不再套用表格工具条的表左对齐与上移偏移。
        const tableDOM = tableAtSelection();
        if (tableDOM && !isDomNodeVisibleInEditor(tableDOM, page)) {
          setBubbleAnchor(null);
          return;
        }
        setBubbleAnchor(anchor);
      } catch {
        setBubbleAnchor(null);
      }
    },
    [rootRef, preview, editable, canAnnotate],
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

  // 订阅编辑器核心事件以驱动浮动坐标与斜杠状态
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const onUpdate = ({
      transaction,
    }: {
      transaction: { docChanged: boolean };
    }) => {
      if (!transaction.docChanged || !editor.isEditable) return;
      syncSlash(editor);
      scheduleFloating(editor);
      const currentHover = hoverMediaTargetRef.current;
      const page = stageOf(rootRef.current);
      if (currentHover && page) {
        let nextHover = measureMediaBlockAnchor(
          editor,
          page,
          currentHover.pos,
          currentHover.kind,
        );
        if (!nextHover && currentHover.blockId) {
          editor.state.doc.descendants((node, pos) => {
            if (nextHover) return false;
            if (
              node.type.name === currentHover.kind &&
              node.attrs?.id === currentHover.blockId
            ) {
              nextHover = measureMediaBlockAnchor(
                editor,
                page,
                pos,
                currentHover.kind,
              );
              return false;
            }
            return true;
          });
        }
        setHoverMediaTarget((prev) =>
          sameHoverMediaTarget(prev, nextHover) ? prev : nextHover,
        );
      }
    };
    const onSelectionUpdate = () => {
      setSelection(!editor.state.selection.empty);
      syncSlash(editor);
      scheduleFloating(editor);
    };
    const onFocus = () => {
      setEditorFocused(true);
      setHandlesSuppressed(false);
      scheduleFloating(editor);
    };
    const onBlur = ({ event }: { event: FocusEvent }) => {
      const next = event.relatedTarget as Node | null;
      if (next && bubbleRef.current?.contains(next)) return;
      setEditorFocused(false);
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.getMeta(blockFoldKey)) {
        scheduleFloating(editor);
      }
    };
    editor.on("update", onUpdate);
    editor.on("selectionUpdate", onSelectionUpdate);
    editor.on("transaction", onTransaction);
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    return () => {
      editor.off("update", onUpdate);
      editor.off("selectionUpdate", onSelectionUpdate);
      editor.off("transaction", onTransaction);
      editor.off("focus", onFocus);
      editor.off("blur", onBlur);
    };
  }, [editor, syncSlash, scheduleFloating]);

  useEffect(() => {
    if (!disabled) return;
    setMenu(null);
    setSlash(null);
    setFloatingPicker(null);
    if (!canAnnotateRef.current) {
      setBubbleAnchor(null);
    }
    setHoverBlock(null);
    setHoverSubBlock(null);
    setHoverListItemPos(null);
    clearHoverMediaNow();
    setHandlesSuppressed(false);
  }, [disabled, clearHoverMediaNow]);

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

  useEffect(() => {
    if (menu) {
      menuRef.current?.focus({ preventScroll: true });
    }
    if (editor && !editor.isDestroyed) {
      setInsertAnchorHighlight(
        editor,
        menu?.kind === "insert" ? menu.blockPos : null,
      );
    }
  }, [menu, editor]);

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
    const resize = () => {
      syncFloating(editor);
      const cur = hoverMediaTargetRef.current;
      const page = stageOf(rootRef.current);
      if (cur && page) {
        const nextHover = measureMediaBlockAnchor(
          editor,
          page,
          cur.pos,
          cur.kind,
        );
        setHoverMediaTarget((prev) =>
          sameHoverMediaTarget(prev, nextHover) ? prev : nextHover,
        );
      }
    };
    window.addEventListener("resize", resize);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, [editor, syncFloating, rootRef]);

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
        if (!editor.isDestroyed) {
          syncFloating(editor);
          const cur = hoverMediaTargetRef.current;
          if (cur) {
            const nextHover = measureMediaBlockAnchor(
              editor,
              page,
              cur.pos,
              cur.kind,
            );
            setHoverMediaTarget((prev) =>
              sameHoverMediaTarget(prev, nextHover) ? prev : nextHover,
            );
          }
        }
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
  }, [editor, syncFloating, rootRef]);

  useEffect(() => {
    const page = stageOf(rootRef.current);
    if (!editor || !page) return;
    const dom = editor.view.dom;
    let frame = 0;
    const move = (event: MouseEvent) => {
      const target = event.target as Element | null;
      const inHoverMediaChrome = Boolean(
        target?.closest(
          '.editor-bubble[data-bubble-context="image"], .editor-bubble[data-bubble-context="mermaid"]',
        ),
      );
      if (inHoverMediaChrome) {
        clearHoverMediaLeaveTimer();
        lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
        return;
      }
      if (target?.closest(".block-handle, .block-fold-standalone")) {
        lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
        return;
      }
      if (editor.isEditable && !menu && !dragging) {
        const figureEl = target?.closest<HTMLElement>(
          ".tiptap .image-block .image-figure",
        );
        const imageEl = figureEl?.closest<HTMLElement>(".image-block") ?? null;
        const mermaidEl = !imageEl
          ? (target?.closest<HTMLElement>(
              ".tiptap .kdoc-mermaid-block-editor",
            ) ?? null)
          : null;
        if (imageEl) {
          const imgPos = resolveMediaBlockPosFromDom(editor, imageEl, "image");
          const nextHover =
            imgPos !== null
              ? measureMediaBlockAnchor(editor, page, imgPos, "image")
              : null;
          if (nextHover) {
            clearHoverMediaLeaveTimer();
            setHoverMediaTarget((prev) =>
              sameHoverMediaTarget(prev, nextHover) ? prev : nextHover,
            );
          }
        } else if (mermaidEl) {
          const mmdPos = resolveMediaBlockPosFromDom(
            editor,
            mermaidEl,
            "mermaidBlock",
          );
          const nextHover =
            mmdPos !== null
              ? measureMediaBlockAnchor(editor, page, mmdPos, "mermaidBlock")
              : null;
          if (nextHover) {
            clearHoverMediaLeaveTimer();
            setHoverMediaTarget((prev) =>
              sameHoverMediaTarget(prev, nextHover) ? prev : nextHover,
            );
          }
        } else if (hoverMediaTargetRef.current) {
          scheduleHoverMediaClear();
        }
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
          safeNodeAt(editor.state.doc, hoverBlockRef.current.pos)?.type.name ===
            "table"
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
        const nextItemPos = listItemPosAtPoint(
          editor,
          page,
          event.clientX,
          event.clientY,
        );
        setHoverListItemPos((prev) =>
          prev === nextItemPos ? prev : nextItemPos,
        );

        const pos = lockedOuterTablePos ?? blockPosAtY(editor, event.clientY);
        let next = pos === null ? null : measureBlock(editor, page, pos);
        if (
          next &&
          nextItemPos !== null &&
          isDirectListChild(editor, next.pos, nextItemPos)
        ) {
          const lineOffset = measureListItemLineOffset(
            editor,
            page,
            next.top,
            nextItemPos,
          );
          if (lineOffset !== null) {
            next = { ...next, line: lineOffset };
          }
        }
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
        setHoverSubBlock((prev) => {
          let alignedSub = nextSub;
          if (
            alignedSub &&
            nextItemPos !== null &&
            isDirectListChild(editor, alignedSub.pos, nextItemPos)
          ) {
            const lineOffset = measureListItemLineOffset(
              editor,
              page,
              alignedSub.top,
              nextItemPos,
            );
            if (lineOffset !== null) {
              alignedSub = { ...alignedSub, line: lineOffset };
            }
          }
          return sameNestedBlock(prev, alignedSub) ? prev : alignedSub;
        });
      });
    };
    const leave = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      setHoverBlock(null);
      setHoverSubBlock(null);
      setHoverListItemPos(null);
      if (hoverMediaTargetRef.current) {
        scheduleHoverMediaClear();
      }
    };
    const dismissOnEdit = (event?: Event) => {
      const target = event?.target as Element | null;
      if (target?.closest?.(".kdoc-mermaid-editor-panel")) {
        return;
      }
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      setHoverBlock((prev) => (prev === null ? prev : null));
      setHoverSubBlock((prev) => (prev === null ? prev : null));
      setHoverListItemPos((prev) => (prev === null ? prev : null));
      clearHoverMediaNow();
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
      dismissOnEdit(event);
    };
    const mouseDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".block-handle, .block-fold-standalone")) return;
      setHandlesSuppressed((prev) => (prev ? false : prev));
      setHoverBlock((prev) => (prev === null ? prev : null));
      setHoverSubBlock((prev) => (prev === null ? prev : null));
      setHoverListItemPos((prev) => (prev === null ? prev : null));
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
      setHoverBlock((prev) => (prev && safeDomVisible(prev.pos) ? prev : null));
      setHoverSubBlock((prev) =>
        prev && safeDomVisible(prev.pos) ? prev : null,
      );
      setHoverListItemPos((prev) =>
        prev !== null && safeDomVisible(prev) ? prev : null,
      );
      setMenu((prev) => (prev && safeDomVisible(prev.blockPos) ? prev : null));
      setHoverMediaTarget((prev) => {
        if (!prev) return prev;
        return safeDomVisible(prev.pos)
          ? measureMediaBlockAnchor(editor, page, prev.pos, prev.kind)
          : null;
      });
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
      page.removeEventListener(EDITOR_VISIBILITY_SYNC_EVENT, onVisibilitySync);
      page.removeEventListener("toggle", onVisibilitySync, true);
      dom.removeEventListener("keydown", keyDown);
      dom.removeEventListener("beforeinput", dismissOnEdit);
      dom.removeEventListener("compositionstart", dismissOnEdit);
      dom.removeEventListener("mousedown", mouseDown, true);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [
    editor,
    syncFloating,
    rootRef,
    menu,
    dragging,
    clearHoverMediaLeaveTimer,
    clearHoverMediaNow,
    scheduleHoverMediaClear,
  ]);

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

  useEffect(() => {
    if (!menu && !slash?.open && !floatingPicker) return;
    const down = (event: PointerEvent) => {
      const composed = event.composedPath?.() ?? [];
      const firstEl = composed.find(
        (item): item is Element => item instanceof Element,
      );
      if (
        isEventInsideNode(event, menuRef.current) ||
        isEventInsideNode(event, slashMenuRef.current) ||
        isEventInsideNode(event, floatingPickerRef.current) ||
        (firstEl &&
          rootRef.current?.contains(firstEl) &&
          Boolean(firstEl.closest(".block-handle, .block-fold-standalone")))
      )
        return;
      setMenu(null);
      setFloatingPicker(null);
      setSlash(null);
      setSlashAnchor(null);
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [menu, slash?.open, floatingPicker, rootRef]);

  const getVisiblePageBounds = useCallback(
    (page: HTMLElement): FloatingViewportBounds => {
      const pageRect = page.getBoundingClientRect();
      const scrollContainer =
        page.closest<HTMLElement>(".editor-canvas") ??
        findScrollParent(rootRef.current);
      const boundsRect = scrollContainer?.getBoundingClientRect();
      const classicToolbar = rootRef.current?.querySelector<HTMLElement>(
        ".kdoc-classic-toolbar",
      );
      const toolbarBottom = classicToolbar
        ? classicToolbar.getBoundingClientRect().bottom
        : 0;
      const viewTop = Math.max(
        boundsRect ? boundsRect.top : 0,
        toolbarBottom,
        0,
      );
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
    [rootRef],
  );

  const activeSlashCtx =
    editor && slash?.open && !disabled && chrome.slashMenu && slashAnchor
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
  }, [menu, menuAnchor, getVisiblePageBounds, rootRef]);

  const placeSlashMenu = useCallback(() => {
    const el = slashMenuRef.current;
    const page = stageOf(rootRef.current);
    if (
      !slash?.open ||
      disabled ||
      !chrome.slashMenu ||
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
    chrome.slashMenu,
    slashAnchor,
    getVisiblePageBounds,
    rootRef,
  ]);

  useLayoutEffect(() => {
    placeBlockMenu();
  }, [placeBlockMenu, menuItems.length, aiEnabled, canAnnotate]);

  useLayoutEffect(() => {
    placeSlashMenu();
  }, [placeSlashMenu, activeSlashCtx?.query, activeSlashItems.length]);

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
  }, [menu, slash?.open, placeBlockMenu, placeSlashMenu, rootRef]);

  const documentLinkRange = hasDocumentLinkRequest
    ? documentLinkSelection(editor.state)
    : null;
  const hasActiveTextOrTableSelection =
    (selection && !(editor.state.selection instanceof NodeSelection)) ||
    Boolean(documentLinkRange?.occurrenceId);
  const hoverBubbleTarget =
    !disabled &&
    chrome.selectionBubble &&
    !menu &&
    !dragging &&
    !hasActiveTextOrTableSelection &&
    hoverMediaTarget
      ? hoverMediaTarget
      : null;
  const effectiveBubbleAnchor = hoverBubbleTarget
    ? hoverBubbleTarget.anchor
    : bubbleAnchor;

  useLayoutEffect(() => {
    const el = bubbleRef.current;
    const page = stageOf(rootRef.current);
    if (!el || !page || !effectiveBubbleAnchor) return;
    const scrollContainer =
      page.closest<HTMLElement>(".editor-canvas") ??
      findScrollParent(rootRef.current);
    const place = () => {
      const pageRect = page.getBoundingClientRect();
      const bounds = scrollContainer?.getBoundingClientRect() ?? pageRect;
      const half = el.offsetWidth / 2;
      const visibleLeft = Math.max(pageRect.left, bounds.left);
      const visibleRight = Math.min(pageRect.right, bounds.right);
      const min = Math.max(
        visibleLeft - pageRect.left + half + 4,
        effectiveBubbleAnchor.tableLeft !== undefined
          ? effectiveBubbleAnchor.tableLeft + half + 12
          : Number.NEGATIVE_INFINITY,
      );
      const max = Math.max(min, visibleRight - pageRect.left - half - 4);
      el.style.left = `${Math.min(Math.max(effectiveBubbleAnchor.left, min), max)}px`;

      const height = el.offsetHeight;
      const classicToolbar = rootRef.current?.querySelector<HTMLElement>(
        ".kdoc-classic-toolbar",
      );
      const toolbarBottom = classicToolbar
        ? classicToolbar.getBoundingClientRect().bottom
        : 0;
      const viewTop = Math.min(
        Math.max(bounds.top, toolbarBottom, 0),
        window.innerHeight,
      );
      const viewBottom = Math.min(bounds.bottom, window.innerHeight);
      const aboveTop = pageRect.top + effectiveBubbleAnchor.top - height - 8;
      const belowBottom =
        pageRect.top + effectiveBubbleAnchor.bottom + 8 + height;
      let placement: "above" | "below" = "above";
      if (aboveTop < viewTop && belowBottom <= viewBottom) {
        placement = "below";
      }
      const anchorVisible =
        pageRect.top + effectiveBubbleAnchor.bottom >= viewTop &&
        pageRect.top + effectiveBubbleAnchor.top <= viewBottom;
      el.dataset.placement = anchorVisible ? placement : "hidden";
      const inlineTop =
        placement === "below"
          ? effectiveBubbleAnchor.bottom
          : effectiveBubbleAnchor.top + Math.max(0, viewTop - aboveTop);
      el.style.top = `${inlineTop}px`;
      el.dataset.placed = "true";
    };
    place();
    let frame = 0;
    const schedulePlace = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    const observer = new ResizeObserver(place);
    observer.observe(el);
    document.addEventListener("scroll", schedulePlace, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", schedulePlace);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener("scroll", schedulePlace, true);
      window.removeEventListener("resize", schedulePlace);
      observer.disconnect();
    };
  }, [effectiveBubbleAnchor, menu, selection, dragging, disabled, rootRef]);

  const closeMenu = useCallback(
    (focusEditor = true) => {
      setMenu(null);
      setFloatingPicker(null);
      setHoverBlock(null);
      setHoverSubBlock(null);
      setHoverListItemPos(null);
      setHandlesSuppressed(false);
      if (focusEditor) editor.view.focus();
    },
    [editor],
  );

  const openMenuAt = (
    layer: HandleLayer,
    kind: "insert" | "block",
    block: BlockBox,
  ) => {
    const node = safeNodeAt(editor.state.doc, block.pos);
    if (!node) return;
    const { selection: curSel } = editor.state;
    const alreadySelected = node.isAtom
      ? curSel instanceof NodeSelection && curSel.from === block.pos
      : curSel.from >= block.pos &&
        curSel.to <= block.pos + node.nodeSize &&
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

  const slashInsert = (kind: string) => {
    // Slash `/table` or `/columns` already clears `slash` and `slashAnchor` before
    // calling `onInsertKind`, so capture `slashAnchor` before clearing it.
    const currentSlashAnchor = slashAnchor;
    const ctx = slashContextAtCursor(editor.state);
    setSlash(null);
    setSlashAnchor(null);
    if (kind === "inlineMath" || ctx?.inlineOnly) {
      if (ctx) {
        editor.view.dispatch(editor.state.tr.delete(ctx.from, ctx.to));
        if (kind === "inlineMath") {
          onOpenInlineMathAtSelection();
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
        onOpenAiFromSlash(target.anchor.pos, currentSlashAnchor ?? undefined);
      }
      return;
    }
    onInsertKind(kind, target.anchor.pos);
  };

  if (keyHandlerRef) {
    keyHandlerRef.current = (view, event) => {
      const current = slashRef.current;
      if (current?.open) {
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
          if (item) slashInsert(item.kind);
          return true;
        }
        return false;
      }
      if (
        chrome.slashMenu &&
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
    };
  }

  if (closeOverlaysRef) {
    closeOverlaysRef.current = () => {
      setMenu(null);
      setFloatingPicker(null);
      setHoverBlock(null);
      setHoverSubBlock(null);
      setHoverListItemPos(null);
      clearHoverMediaNow();
      setHandlesSuppressed(false);
      setSlash(null);
      setSlashAnchor(null);
    };
  }

  const openPickerForKind = (
    kind: "table" | "columns",
    anchor?: number | null,
    placement: boolean | BlockInsertPlacement = false,
  ) => {
    const menuEl = menuRef.current;
    const pageEl = stageOf(rootRef.current);
    if (!pageEl) return false;
    const pageRect = pageEl.getBoundingClientRect();
    const resolvedPlacement: BlockInsertPlacement =
      placement === true
        ? "after"
        : placement === false
          ? "replace"
          : placement;
    if (menuEl) {
      const menuRect = menuEl.getBoundingClientRect();
      setFloatingPicker({
        kind,
        top: Math.max(0, menuRect.top - pageRect.top),
        left: Math.max(0, menuRect.right - pageRect.left + 8),
        anchorPos: anchor ?? null,
        placement: resolvedPlacement,
      });
      return true;
    }
    if (slashAnchor) {
      setFloatingPicker({
        kind,
        top: Math.max(0, slashAnchor.top),
        left: Math.max(0, slashAnchor.left + (kind === "columns" ? 0 : 160)),
        anchorPos: anchor ?? null,
        placement: resolvedPlacement,
      });
      return true;
    }
    return false;
  };

  if (openTablePickerRef) {
    openTablePickerRef.current = (anchor, placement = false) =>
      openPickerForKind("table", anchor, placement);
  }
  if (openColumnsPickerRef) {
    openColumnsPickerRef.current = (anchor, placement = false) =>
      openPickerForKind("columns", anchor, placement);
  }

  const activeMenuBlockPos = menu
    ? menu.blockPos
    : selectionDeepestBlockPos(editor);
  const menuFilteredItems = filterInsertItemsForPos(
    menuItems,
    editor.state,
    activeMenuBlockPos,
    restriction,
  );

  const bubbleMounted =
    Boolean(hoverBubbleTarget) ||
    (!!bubbleAnchor &&
      selectionVisible &&
      (selection || Boolean(documentLinkRange?.occurrenceId)) &&
      !dragging &&
      !menu &&
      (!disabled || canAnnotate));
  const bubbleIdle = hoverBubbleTarget
    ? false
    : disabled && canAnnotate
      ? false
      : !(editorFocused || bubbleFocusHold);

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
            item.pos !== handleBlock?.pos && item.pos !== innerHandleBlock?.pos,
        )
      : [];

  const foldPosForBlock = (
    block: BlockBox | null,
    node: ReturnType<typeof safeNodeAt>,
  ): number | null => {
    if (!block || !node) return null;
    if (node.type.name === "heading") {
      return canFoldNodeAt(editor.state.doc, block.pos) ? block.pos : null;
    }
    if (
      LIST_CONTAINER_SET.has(node.type.name) &&
      hoverListItemPos !== null &&
      isDirectListChild(editor, block.pos, hoverListItemPos)
    ) {
      return canFoldNodeAt(editor.state.doc, hoverListItemPos)
        ? hoverListItemPos
        : null;
    }
    return null;
  };

  const outerFoldPos = foldPosForBlock(handleBlock, outerHandleNode);
  const outerFoldVisible =
    outerFoldPos !== null &&
    (hoverBlock !== null || isNodeFolded(editor.state, outerFoldPos));

  const innerFoldPos = foldPosForBlock(innerHandleBlock, innerHandleNode);
  const innerFoldVisible =
    innerFoldPos !== null &&
    (hoverSubBlock !== null || isNodeFolded(editor.state, innerFoldPos));

  const pageEl = stageOf(rootRef.current);
  const hoverFoldAnchor =
    pageEl &&
    hoverListItemPos !== null &&
    hoverListItemPos !== outerFoldPos &&
    hoverListItemPos !== innerFoldPos &&
    canFoldNodeAt(editor.state.doc, hoverListItemPos)
      ? measureFoldAnchor(editor, pageEl, hoverListItemPos)
      : null;

  const [permVersion, setPermVersion] = useState(0);
  const prevBlockMenuEditRef = useRef<{
    blockPos: number;
    canEdit: boolean;
  } | null>(null);
  useEffect(() => {
    if (!menu || !editor || editor.isDestroyed) {
      prevBlockMenuEditRef.current = null;
      return;
    }
    prevBlockMenuEditRef.current = {
      blockPos: menu.blockPos,
      canEdit: resolveBlockPermissionAt(editor.state, menu.blockPos).edit,
    };
  }, [menu, editor]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    return subscribeBlockPermissionSync(editor.view, () => {
      if (editor.isDestroyed) return;
      setMenu((prev) => {
        if (!prev) return prev;
        const perm = resolveBlockPermissionAt(editor.state, prev.blockPos);
        const editTightened =
          prevBlockMenuEditRef.current?.blockPos === prev.blockPos &&
          prevBlockMenuEditRef.current.canEdit &&
          !perm.edit;
        const locked =
          prev.kind === "insert"
            ? !perm.insertBefore && !perm.insertAfter && !perm.insertChild
            : editTightened ||
              (!perm.edit &&
                !perm.delete &&
                !perm.move &&
                !perm.insertBefore &&
                !perm.insertAfter);
        return locked ? null : prev;
      });
      setFloatingPicker((prev) => {
        if (!prev) return prev;
        const pos = prev.anchorPos ?? editor.state.selection.from;
        return canEditBlockAt(editor.state, pos) ? prev : null;
      });
      if (!canEditBlockAt(editor.state, editor.state.selection.from)) {
        setSlash(null);
        setSlashAnchor(null);
      }
      setPermVersion((v) => v + 1);
    });
  }, [editor]);
  void permVersion;

  return (
    <>
      {!preview && chrome.blockRail && (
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
          dragEnabled={chrome.drag && !disabled}
          editorReadOnly={disabled}
          onCopyBlockLink={onCopyBlockLink}
          outerFoldPos={outerFoldPos}
          outerFoldVisible={outerFoldVisible}
          innerFoldPos={innerFoldPos}
          innerFoldVisible={innerFoldVisible}
          hoverFoldAnchor={hoverFoldAnchor}
          collapsedFoldAnchors={collapsedFoldAnchors}
          onToggleFold={(pos) => {
            toggleFoldAt(editor.view, pos);
          }}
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
        chrome.blockToolbar &&
        contextual &&
        selectionVisible &&
        (contextToolbarBlock ?? selectionBlock) && (
          <div
            className="block-toolbar"
            role="toolbar"
            aria-label="当前块设置"
            style={{
              top: (contextToolbarBlock ?? selectionBlock)!.top - 6,
              left: (contextToolbarBlock ?? selectionBlock)!.left,
            }}
          >
            {renderContextualToolbar()}
          </div>
        )}
      {menu &&
        !disabled &&
        chrome.blockMenu &&
        renderBlockMenu({
          kind: menu.kind,
          blockPos: menu.blockPos,
          layer: menu.layer,
          menuRef,
          anchor:
            menuAnchor && placedMenu
              ? {
                  ...menuAnchor,
                  top: placedMenu.top,
                  left: placedMenu.left,
                }
              : menuAnchor,
          scrollMaxHeight: placedMenu?.scrollMaxHeight,
          menuFilteredItems,
          onClose: closeMenu,
          onOpenAi: (coords) =>
            onOpenAiFromMenu(menu.kind, menu.blockPos, coords),
          onInsertTable: (rows, cols, forceAfter, placement) => {
            const targetPos = menu.blockPos ?? selectionDeepestBlockPos(editor);
            onInsertBlockAt(
              targetPos,
              createTableContent(
                rows,
                cols,
                computeInitialTableColumnWidths(
                  cols,
                  availableTableWidth(targetPos),
                ),
              ),
              placement ?? forceAfter,
            );
            closeMenu();
          },
          onInsertColumns: (cols, forceAfter, placement) => {
            const targetPos = menu.blockPos ?? selectionDeepestBlockPos(editor);
            onInsertBlockAt(
              targetPos,
              createColumnsContent(cols),
              placement ?? forceAfter,
            );
            closeMenu();
          },
        })}
      {slash?.open &&
        !disabled &&
        chrome.slashMenu &&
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
                <span className="editor-slash-empty">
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
                  onClick={() => slashInsert(item.kind)}
                >
                  {item.label}
                </Button>
              ))}
            </div>
          );
        })()}
      {!disabled && chrome.tableGuide && (
        <TableInsertGuide
          editor={editor}
          editorElement={stageOf(rootRef.current)}
          onCopyBlockLink={onCopyBlockLink}
        />
      )}
      {floatingPicker && !disabled && (
        <div
          ref={floatingPickerRef}
          className={
            floatingPicker.kind === "columns"
              ? "kdoc-columns-picker-anchor"
              : "kdoc-table-grid-picker-anchor"
          }
          style={{ top: floatingPicker.top, left: floatingPicker.left }}
        >
          {floatingPicker.kind === "table" ? (
            <TableGridPicker
              onSelect={(rows, cols) => {
                const targetPos =
                  floatingPicker.anchorPos ?? selectionDeepestBlockPos(editor);
                onInsertBlockAt(
                  targetPos,
                  createTableContent(
                    rows,
                    cols,
                    computeInitialTableColumnWidths(
                      cols,
                      availableTableWidth(targetPos),
                    ),
                  ),
                  floatingPicker.placement ?? false,
                );
                setFloatingPicker(null);
                closeMenu();
              }}
              onClose={() => setFloatingPicker(null)}
            />
          ) : (
            <ColumnsCountPicker
              onSelect={(cols) => {
                const targetPos =
                  floatingPicker.anchorPos ?? selectionDeepestBlockPos(editor);
                onInsertBlockAt(
                  targetPos,
                  createColumnsContent(cols),
                  floatingPicker.placement ?? false,
                );
                setFloatingPicker(null);
                closeMenu();
              }}
              onClose={() => setFloatingPicker(null)}
            />
          )}
        </div>
      )}
      {bubbleMounted &&
        chrome.selectionBubble &&
        effectiveBubbleAnchor &&
        renderSelectionBubble({
          bubbleRef,
          bubbleAnchor: effectiveBubbleAnchor,
          bubbleIdle,
          hoveredMedia: hoverBubbleTarget
            ? { kind: hoverBubbleTarget.kind, pos: hoverBubbleTarget.pos }
            : null,
          onToolbarMouseEnter: hoverBubbleTarget
            ? onHoverToolbarMouseEnter
            : undefined,
          onToolbarMouseLeave: hoverBubbleTarget
            ? onHoverToolbarMouseLeave
            : undefined,
          onBlurOutside: (next) => {
            if (
              next &&
              (bubbleRef.current?.contains(next) ||
                stageOf(rootRef.current)?.contains(next))
            ) {
              return;
            }
            setEditorFocused(false);
          },
        })}
      {children}
    </>
  );
}
