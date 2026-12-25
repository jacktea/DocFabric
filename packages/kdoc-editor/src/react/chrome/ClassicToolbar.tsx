import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type { Editor } from "@tiptap/core";
import { undo, redo } from "@tiptap/pm/history";
import { NodeSelection } from "@tiptap/pm/state";
import { Button } from "./EditorPrimitives.tsx";
import {
  getActiveElementInRoot,
  isEventInsideNode,
} from "../../core/domRoot.ts";
import {
  dispatchHostShortcutOnce,
  matchIgnoredShortcut,
  type KdocHostShortcutHandler,
} from "../../core/shortcuts.ts";
import {
  applyTextStyle,
  blockAlignLabels,
  blockAligns,
  canEditBlockAt,
  changeIndent,
  classicOverflowItemsForBreakpoint,
  clearClassicFormatting,
  deleteBlockTransaction,
  deleteTableColumn,
  deleteTableRow,
  distributeTableColumnsEvenly,
  executeClassicBlockToggle,
  fontSizeOptions,
  imageAlignAttr,
  imageAlignLabels,
  imageAlignOf,
  imageAligns,
  insertTableColumnAfter,
  insertTableColumnBefore,
  insertTableRowAbove,
  insertTableRowBelow,
  mergeTableCells,
  readClassicToolbarSnapshot,
  removeTable,
  resolveClassicToolbarBreakpoint,
  resolveClassicToolbarCapabilities,
  selectionDeepestBlockPos,
  setAlign,
  setCellBackground,
  setCellBorder,
  splitTableCells,
  subscribeBlockPermissionSync,
  toggleTableHeaderColumn,
  toggleTableHeaderRow,
  UNSET_BORDER,
  type BlockAlign,
  type BlockConvertTarget,
  type ClassicHostCapabilities,
  type ClassicOverflowItemId,
  type ClassicToolbarBreakpoint,
  type EditorBlockRestriction,
  type ImageAlign,
  type KdocEditorPreset,
} from "../../core/index.ts";
import { BorderControl } from "./BorderPanel.tsx";
import { FillColorControl, TextColorControl } from "./ColorPickerPanels.tsx";
import { EditorIcon, type EditorIconName } from "./EditorIcon.tsx";
import { IconButton } from "./IconButton.tsx";
import { TableGridPicker } from "./TableGridPicker.tsx";
import { ColumnsCountPicker } from "./ColumnsCountPicker.tsx";

type ClassicDropdownId =
  | "blockStyle"
  | "fontSize"
  | "align"
  | "image"
  | "table"
  | "insertComponents"
  | "more"
  | null;

export interface ClassicToolbarProps {
  editor: Editor;
  preset?: KdocEditorPreset;
  stickyHeader?: boolean;
  readOnly?: boolean;
  ignoredShortcuts?: readonly string[];
  onHostShortcut?: KdocHostShortcutHandler;
  restriction?: EditorBlockRestriction;
  insertKinds?: readonly (readonly [string, string])[];
  capabilities?: ClassicHostCapabilities;
  toolbarVersion?: number;
  /** 可选宽度覆盖（用于单测或外部受控断点）；未传时由 ResizeObserver 实时测量。 */
  toolbarWidth?: number;
  imageCropEnabled?: boolean;
  canAnnotate?: boolean;
  aiEnabled?: boolean;
  onInsertKind: (kind: string) => void;
  onInsertTable: (rows: number, cols: number) => void;
  onOpenLinkDialog: () => void;
  onInsertInlineMath?: () => void;
  onImageAction?: (mode: "upload" | "picker" | "url") => void;
  onImageCrop?: (target: {
    assetId: string;
    altText?: string;
    blockId: string;
  }) => void;
  onImageEditCaption?: (blockId: string) => void;
  onAnnotateBlock?: (blockId: string) => void;
  onAnnotate?: () => void;
  onOpenAi?: (triggerEl?: HTMLElement | null) => void;
  showImageContextBar?: boolean;
  /** 关闭后不再渲染顶栏表格快捷条；由 TableInsertGuide/TablePopToolbar 承担（默认 true）。 */
  showTableContextBar?: boolean;
  renderContextualContent?: () => ReactNode;
}

const ALIGN_ICONS: Record<BlockAlign, EditorIconName> = {
  left: "align-left",
  center: "align-center",
  right: "align-right",
  justify: "align-justify",
};

const COMPONENT_ICONS: Record<string, EditorIconName> = {
  callout: "callout",
  details: "details",
  tabs: "tabs",
  steps: "steps",
  columns: "columns",
  codeBlock: "code-block",
  inlineMath: "sigma",
  mathBlock: "sigma",
  mermaidBlock: "mermaid",
  attachment: "paperclip",
  drawingBlock: "drawing",
  snippetRef: "snippet",
  documentRef: "file-text",
};

export function ClassicToolbar({
  editor,
  preset = "classic-standard",
  stickyHeader = true,
  readOnly: propReadOnly = false,
  ignoredShortcuts,
  onHostShortcut,
  restriction,
  insertKinds,
  capabilities,
  toolbarVersion = 0,
  toolbarWidth,
  imageCropEnabled = true,
  canAnnotate = false,
  aiEnabled = false,
  onInsertKind,
  onInsertTable,
  onOpenLinkDialog,
  onInsertInlineMath,
  onImageAction,
  onImageCrop,
  onImageEditCaption,
  onAnnotateBlock,
  onAnnotate,
  onOpenAi,
  showImageContextBar = true,
  showTableContextBar = true,
  renderContextualContent,
}: ClassicToolbarProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const triggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const activePopoverRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(0);
  const [permVersion, setPermVersion] = useState<number>(0);
  const [openDropdown, setOpenDropdown] = useState<ClassicDropdownId>(null);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    return subscribeBlockPermissionSync(editor.view, () => {
      setPermVersion((v) => v + 1);
    });
  }, [editor]);

  // permVersion & toolbarVersion intentionally invalidate block permission checks.
  void permVersion;
  void toolbarVersion;
  const selectionCanEdit =
    editor && !editor.isDestroyed
      ? canEditBlockAt(editor.state, editor.state.selection.from)
      : true;
  const readOnly = propReadOnly || !selectionCanEdit;
  const [columnsPickerPos, setColumnsPickerPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | undefined>(
    undefined,
  );

  useEffect(() => {
    if (typeof toolbarWidth === "number") return;
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width || el.clientWidth;
      setMeasuredWidth((prev) => (Math.abs(prev - w) < 1 ? prev : w));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width;
      if (typeof width === "number" && width > 0) {
        setMeasuredWidth((prev) => (Math.abs(prev - width) < 1 ? prev : width));
      } else {
        measure();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [toolbarWidth]);

  useEffect(() => {
    if (openDropdown !== "insertComponents" && openDropdown !== "more") {
      setColumnsPickerPos(null);
    }
  }, [openDropdown]);

  useEffect(() => {
    if (readOnly && openDropdown !== null) {
      setOpenDropdown(null);
    }
  }, [readOnly, openDropdown]);

  const closeDropdown = useCallback((restoreFocus = false) => {
    setOpenDropdown((prev) => {
      if (prev && restoreFocus) {
        const trigger = triggerRefs.current[prev];
        requestAnimationFrame(() => trigger?.focus());
      }
      return null;
    });
  }, []);

  const effectiveWidth =
    typeof toolbarWidth === "number" ? toolbarWidth : measuredWidth;
  const breakpoint: ClassicToolbarBreakpoint =
    resolveClassicToolbarBreakpoint(effectiveWidth);
  const overflowSet = classicOverflowItemsForBreakpoint(breakpoint);
  const inOverflow = (id: ClassicOverflowItemId) => overflowSet.has(id);

  // 所有下拉弹层（含「更多」、插入组件、表格网格等）统一按触发器与视口剩余
  // 空间定位（position: fixed + 视口夹取），既逃逸宿主卡片 overflow: hidden
  // 裁切，又防止窄视口下靠左/靠右/靠底溢出口外。
  useLayoutEffect(() => {
    if (!openDropdown) {
      setPopoverStyle(undefined);
      return;
    }
    const padding = 8;
    const gap = 4;
    const computePlacement = (
      triggerRect: DOMRect,
      width: number,
      height: number,
    ) => {
      const availWidth = Math.max(120, window.innerWidth - padding * 2);
      const effectivePopWidth = Math.min(width, availWidth);
      const preferredLeft =
        openDropdown === "more"
          ? triggerRect.right - effectivePopWidth
          : triggerRect.left;
      const maxLeft = Math.max(
        padding,
        window.innerWidth - effectivePopWidth - padding,
      );
      const left = Math.min(Math.max(preferredLeft, padding), maxLeft);

      const spaceBelow =
        window.innerHeight - padding - (triggerRect.bottom + gap);
      const spaceAbove = triggerRect.top - gap - padding;
      let top = triggerRect.bottom + gap;
      let maxHeight: number | undefined;
      if (height > spaceBelow) {
        if (spaceAbove >= height) {
          top = triggerRect.top - gap - height;
        } else if (spaceAbove > spaceBelow) {
          maxHeight = Math.max(120, Math.floor(spaceAbove));
          top = Math.max(
            padding,
            triggerRect.top - gap - Math.min(height, maxHeight),
          );
        } else {
          maxHeight = Math.max(120, Math.floor(spaceBelow));
          top = Math.max(padding, triggerRect.bottom + gap);
        }
      }
      if (top < padding) {
        top = padding;
        maxHeight = Math.max(120, Math.floor(window.innerHeight - padding * 2));
      }
      return { availWidth, left, top, maxHeight };
    };
    const isSameStyle = (
      a: CSSProperties | undefined,
      b: CSSProperties,
    ): boolean =>
      Boolean(a) &&
      a!.position === b.position &&
      a!.top === b.top &&
      a!.left === b.left &&
      a!.right === b.right &&
      a!.maxWidth === b.maxWidth &&
      a!.maxHeight === b.maxHeight &&
      a!.overflowY === b.overflowY;
    const place = () => {
      const trigger = triggerRefs.current[openDropdown];
      const popover = activePopoverRef.current;
      if (!trigger || !popover) return;
      const triggerRect = trigger.getBoundingClientRect();

      // 在 `position: fixed` 且清除历史内联 maxWidth/maxHeight 的真实视口包含块下
      // 测量弹层尺寸：否则 `.kdoc-classic-popover--wide` 首次渲染为 `position: absolute;
      // right: 0` 时会按 28px 触发器包裹容器收缩成 224px，切为 `fixed` 后才撑开到 248px，
      // 导致首次打开右偏 24px 并在第一次滚轮滚动后突然左跳归位。
      const prevScrollTop = popover.scrollTop;
      const prevScrollLeft = popover.scrollLeft;
      const prevInline = {
        position: popover.style.position,
        top: popover.style.top,
        left: popover.style.left,
        right: popover.style.right,
        maxWidth: popover.style.maxWidth,
        maxHeight: popover.style.maxHeight,
        overflowY: popover.style.overflowY,
      };
      popover.style.position = "fixed";
      popover.style.top = "0px";
      popover.style.left = "0px";
      popover.style.right = "auto";
      popover.style.maxWidth = "";
      popover.style.maxHeight = "";
      popover.style.overflowY = "";

      let popRect = popover.getBoundingClientRect();
      let width = popover.offsetWidth || popRect.width;
      let height = popover.offsetHeight || popRect.height;

      if (
        triggerRect.width === 0 &&
        triggerRect.height === 0 &&
        width === 0 &&
        height === 0
      ) {
        Object.assign(popover.style, prevInline);
        popover.scrollTop = prevScrollTop;
        popover.scrollLeft = prevScrollLeft;
        return;
      }

      let placed = computePlacement(triggerRect, width, height);
      if (placed.maxHeight !== undefined || width > placed.availWidth) {
        if (width > placed.availWidth) {
          popover.style.maxWidth = `${Math.round(placed.availWidth)}px`;
        }
        if (placed.maxHeight !== undefined) {
          popover.style.maxHeight = `${placed.maxHeight}px`;
          if (openDropdown === "table") {
            popover.style.overflowY = "auto";
          }
        }
        popRect = popover.getBoundingClientRect();
        const nextWidth = popover.offsetWidth || popRect.width;
        const nextHeight = popover.offsetHeight || popRect.height;
        if (nextWidth !== width || nextHeight !== height) {
          width = nextWidth;
          height = nextHeight;
          placed = computePlacement(triggerRect, width, height);
        }
      }

      Object.assign(popover.style, prevInline);
      popover.scrollTop = prevScrollTop;
      popover.scrollLeft = prevScrollLeft;

      const nextStyle: CSSProperties = {
        position: "fixed",
        top: `${Math.round(placed.top)}px`,
        left: `${Math.round(placed.left)}px`,
        right: "auto",
        ...(width > placed.availWidth
          ? { maxWidth: `${Math.round(placed.availWidth)}px` }
          : {}),
        ...(placed.maxHeight !== undefined
          ? {
              maxHeight: `${placed.maxHeight}px`,
              ...(openDropdown === "table" ? { overflowY: "auto" } : {}),
            }
          : {}),
      };
      setPopoverStyle((prev) =>
        isSameStyle(prev, nextStyle) ? prev : nextStyle,
      );
    };
    const handleScroll = (event: Event) => {
      const popover = activePopoverRef.current;
      const target = event.target;
      if (
        popover &&
        target instanceof Node &&
        (target === popover || popover.contains(target))
      ) {
        return;
      }
      place();
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", handleScroll, true);
    const rootNode = rootRef.current?.getRootNode?.();
    const shadowRoot =
      typeof ShadowRoot !== "undefined" && rootNode instanceof ShadowRoot
        ? rootNode
        : null;
    shadowRoot?.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", handleScroll, true);
      shadowRoot?.removeEventListener("scroll", handleScroll, true);
    };
  }, [openDropdown, breakpoint]);

  useEffect(() => {
    if (!openDropdown) return;
    const handlePointerDown = (event: Event) => {
      if (isEventInsideNode(event, rootRef.current)) return;
      setOpenDropdown(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      const ignored = matchIgnoredShortcut(event, ignoredShortcuts);
      if (ignored) {
        dispatchHostShortcutOnce(ignored, event, onHostShortcut);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDropdown(true);
      }
    };
    const downEvent = "PointerEvent" in window ? "pointerdown" : "mousedown";
    document.addEventListener(downEvent, handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener(downEvent, handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [openDropdown, closeDropdown, ignoredShortcuts, onHostShortcut]);

  const resolvedCaps = useMemo(
    () =>
      resolveClassicToolbarCapabilities({
        preset,
        restriction,
        schema: editor.schema,
        insertKinds,
        capabilities,
      }),
    [preset, restriction, editor.schema, insertKinds, capabilities],
  );

  // toolbarVersion intentionally invalidates snapshot on ProseMirror transactions.
  void toolbarVersion;
  const snapshot = readClassicToolbarSnapshot(editor, restriction, readOnly);

  const toggleDropdown = (id: Exclude<ClassicDropdownId, null>) => {
    if (readOnly) return;
    setPopoverStyle(undefined);
    setOpenDropdown((prev) => (prev === id ? null : id));
  };

  const setTriggerRef =
    (id: Exclude<ClassicDropdownId, null>) =>
    (node: HTMLButtonElement | null) => {
      triggerRefs.current[id] = node;
    };

  const handleToolbarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const ignored = matchIgnoredShortcut(event.nativeEvent, ignoredShortcuts);
    if (ignored) {
      dispatchHostShortcutOnce(ignored, event.nativeEvent, onHostShortcut);
      return;
    }
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('[role="menu"], [data-classic-popover="true"]')) {
      return;
    }
    const row = rowRef.current;
    if (!row) return;
    const items = Array.from(
      row.querySelectorAll<HTMLButtonElement>(
        'button[data-classic-toolbar-item="true"]:not([disabled])',
      ),
    );
    if (items.length === 0) return;
    const active = getActiveElementInRoot(row);
    const idx =
      active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
    let nextIdx = 0;
    if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = items.length - 1;
    else if (event.key === "ArrowRight") {
      nextIdx = idx === -1 ? 0 : (idx + 1) % items.length;
    } else {
      nextIdx = idx <= 0 ? items.length - 1 : idx - 1;
    }
    event.preventDefault();
    items[nextIdx]?.focus();
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const ignored = matchIgnoredShortcut(event.nativeEvent, ignoredShortcuts);
    if (ignored) {
      dispatchHostShortcutOnce(ignored, event.nativeEvent, onHostShortcut);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeDropdown(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const menuEl = event.currentTarget;
    const items = Array.from(
      menuEl.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not([disabled])',
      ),
    );
    if (items.length === 0) return;
    const active = getActiveElementInRoot(menuEl);
    const idx =
      active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
    const nextIdx =
      idx === -1
        ? event.key === "ArrowDown"
          ? 0
          : items.length - 1
        : (idx + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
          items.length;
    event.preventDefault();
    items[nextIdx]?.focus();
  };

  const handleApplyTextStyle = (patch: {
    color?: string | null;
    fontSize?: number | null;
  }) => {
    if (readOnly || snapshot.inCodeBlock) return;
    applyTextStyle(editor, patch, { focus: patch.color === undefined });
  };

  const setHighlight = (hex: string, opacity: number) => {
    if (readOnly || snapshot.inCodeBlock) return;
    editor
      .chain()
      .setMark("highlight", {
        color: hex,
        ...(opacity < 100 ? { opacity } : {}),
      })
      .run();
  };

  const handleToggleMark = (
    mark: "bold" | "italic" | "underline" | "strike" | "code",
  ) => {
    if (readOnly || snapshot.inCodeBlock) return;
    editor.chain().focus().toggleMark(mark).run();
  };

  const handleConvert = (target: BlockConvertTarget) => {
    if (readOnly) return;
    executeClassicBlockToggle(editor, target, restriction);
    setOpenDropdown(null);
  };

  const handleAlign = (align: BlockAlign) => {
    if (readOnly || !snapshot.hasFormattableBlock) return;
    const tr = setAlign(editor.state, align);
    if (tr) editor.view.dispatch(tr);
    editor.commands.focus();
    setOpenDropdown(null);
  };

  const handleIndent = (delta: number) => {
    if (readOnly || !snapshot.hasFormattableBlock) return;
    const tr = changeIndent(editor.state, delta);
    if (tr) editor.view.dispatch(tr);
    editor.commands.focus();
  };

  const blockStyleLabel =
    resolvedCaps.blockStyles.find((opt) => opt.target === snapshot.blockStyle)
      ?.label ?? "正文";

  const alignActive = snapshot.currentAlign ?? "left";
  const alignDisabled = readOnly || !snapshot.hasFormattableBlock;
  const inlineDisabled = readOnly || snapshot.inCodeBlock;
  const linkDisabled =
    readOnly || snapshot.inCodeBlock || snapshot.hasDocumentLink;

  const hasOverflowControls =
    (inOverflow("underline") && resolvedCaps.allowUnderline) ||
    (inOverflow("strike") && resolvedCaps.allowStrike) ||
    (inOverflow("code") && resolvedCaps.allowInlineCode) ||
    (inOverflow("fontSize") && resolvedCaps.allowTextStyle) ||
    inOverflow("clearFormat") ||
    inOverflow("align") ||
    inOverflow("indentDecrease") ||
    inOverflow("indentIncrease") ||
    (inOverflow("orderedList") && resolvedCaps.allowOrderedList) ||
    (inOverflow("taskList") && resolvedCaps.allowTaskList) ||
    (inOverflow("blockquote") && resolvedCaps.allowBlockquote) ||
    (inOverflow("horizontalRule") && resolvedCaps.allowHorizontalRule) ||
    (inOverflow("insertComponents") &&
      resolvedCaps.insertComponents.length > 0);

  const contextualNode = !readOnly ? renderContextualContent?.() : null;
  const showImageBar = showImageContextBar && Boolean(snapshot.selectedImage);
  const showTableBar = showTableContextBar && Boolean(snapshot.table);
  const showContextBar =
    !readOnly && (showTableBar || showImageBar || Boolean(contextualNode));

  return (
    <div
      ref={rootRef}
      className={`kdoc-classic-toolbar${stickyHeader ? " is-sticky" : ""}`}
      data-testid="classic-toolbar"
      data-preset={preset}
      data-sticky={stickyHeader ? "true" : "false"}
      data-breakpoint={breakpoint}
      data-readonly={readOnly ? "true" : "false"}
      data-popover-open={openDropdown ? "true" : undefined}
    >
      <div
        ref={rowRef}
        className="kdoc-classic-toolbar-row"
        role="toolbar"
        aria-label="文档格式化工具栏"
        onKeyDown={handleToolbarKeyDown}
      >
        {/* 1. 历史：撤销 / 重做 */}
        <div className="kdoc-classic-group" role="group" aria-label="历史操作">
          <IconButton
            icon="undo"
            label="撤销"
            title="撤销 (Cmd/Ctrl+Z)"
            data-classic-toolbar-item="true"
            data-classic-action="undo"
            disabled={readOnly || !snapshot.canUndo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!readOnly) undo(editor.state, editor.view.dispatch);
            }}
          />
          <IconButton
            icon="redo"
            label="重做"
            title="重做 (Cmd/Ctrl+Shift+Z)"
            data-classic-toolbar-item="true"
            data-classic-action="redo"
            disabled={readOnly || !snapshot.canRedo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!readOnly) redo(editor.state, editor.view.dispatch);
            }}
          />
        </div>

        {/* 2. 块级样式下拉（正文 / H1-H4） */}
        {resolvedCaps.blockStyles.length > 0 && (
          <>
            <span className="kdoc-classic-sep" aria-hidden="true" />
            <div className="kdoc-classic-dropdown-wrap">
              <Button
                ref={setTriggerRef("blockStyle")}
                type="button"
                variant="ghost"
                size="xs"
                data-classic-toolbar-item="true"
                data-classic-action="block-style"
                aria-label={`${blockStyleLabel} · 段落与标题样式`}
                aria-haspopup="menu"
                aria-expanded={!readOnly && openDropdown === "blockStyle"}
                aria-disabled={readOnly ? "true" : undefined}
                disabled={readOnly}
                className={`kdoc-classic-select-btn${
                  openDropdown === "blockStyle" ? " is-active" : ""
                }`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggleDropdown("blockStyle")}
              >
                <span className="kdoc-classic-select-label">
                  {blockStyleLabel}
                </span>
                <EditorIcon
                  name="chevron-down"
                  size={10}
                  className="editor-icon-chevron"
                />
              </Button>
              {openDropdown === "blockStyle" && !readOnly && (
                <div
                  ref={activePopoverRef}
                  role="menu"
                  aria-label="段落与标题样式"
                  data-classic-popover="true"
                  className="kdoc-classic-popover"
                  style={popoverStyle}
                  onKeyDown={handleMenuKeyDown}
                >
                  {resolvedCaps.blockStyles.map((opt) => {
                    const gate = snapshot.gates.canConvert(opt.target);
                    const active = snapshot.blockStyle === opt.target;
                    return (
                      <Button
                        key={opt.target}
                        type="button"
                        variant="ghost"
                        size="xs"
                        role="menuitem"
                        disabled={!gate.enabled}
                        aria-disabled={!gate.enabled ? "true" : undefined}
                        aria-pressed={active}
                        title={gate.reason ?? opt.label}
                        data-classic-style={opt.target}
                        className={`kdoc-classic-menu-item${
                          active ? " is-active" : ""
                        }`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleConvert(opt.target)}
                      >
                        <span>{opt.label}</span>
                        <span className="kdoc-classic-menu-hint">
                          {opt.shortLabel}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {/* 3. 行内格式 */}
        <span className="kdoc-classic-sep" aria-hidden="true" />
        <div className="kdoc-classic-group" role="group" aria-label="行内格式">
          {resolvedCaps.allowBold && (
            <IconButton
              icon="bold"
              label="加粗"
              title="加粗 (Cmd/Ctrl+B)"
              data-classic-toolbar-item="true"
              data-classic-action="bold"
              pressed={snapshot.activeMarks.bold}
              disabled={inlineDisabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleToggleMark("bold")}
            />
          )}
          {resolvedCaps.allowItalic && (
            <IconButton
              icon="italic"
              label="斜体"
              title="斜体 (Cmd/Ctrl+I)"
              data-classic-toolbar-item="true"
              data-classic-action="italic"
              pressed={snapshot.activeMarks.italic}
              disabled={inlineDisabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleToggleMark("italic")}
            />
          )}
          {resolvedCaps.allowUnderline && !inOverflow("underline") && (
            <IconButton
              icon="underline"
              label="下划线"
              title="下划线 (Cmd/Ctrl+U)"
              data-classic-toolbar-item="true"
              data-classic-action="underline"
              pressed={snapshot.activeMarks.underline}
              disabled={inlineDisabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleToggleMark("underline")}
            />
          )}
          {resolvedCaps.allowStrike && !inOverflow("strike") && (
            <IconButton
              icon="strikethrough"
              label="删除线"
              title="删除线 (Cmd/Ctrl+Shift+X)"
              data-classic-toolbar-item="true"
              data-classic-action="strike"
              pressed={snapshot.activeMarks.strike}
              disabled={inlineDisabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleToggleMark("strike")}
            />
          )}
          {resolvedCaps.allowInlineCode && !inOverflow("code") && (
            <IconButton
              icon="code"
              label="行内代码"
              title="行内代码 (Cmd/Ctrl+E)"
              data-classic-toolbar-item="true"
              data-classic-action="code"
              pressed={snapshot.activeMarks.code}
              disabled={inlineDisabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleToggleMark("code")}
            />
          )}
          {(resolvedCaps.allowTextStyle || resolvedCaps.allowHighlight) && (
            <TextColorControl
              color={snapshot.textColor}
              disabled={inlineDisabled}
              onColor={(hex) => handleApplyTextStyle({ color: hex })}
              highlight={{
                active: snapshot.activeMarks.highlight,
                ...snapshot.highlight,
                onColor: setHighlight,
                onOpacity: (opacity) => {
                  setHighlight(snapshot.highlight.color, opacity);
                },
                onToggle: () => {
                  if (!inlineDisabled)
                    editor.chain().toggleMark("highlight").run();
                },
                onClear: () => {
                  if (!inlineDisabled)
                    editor.chain().unsetMark("highlight").run();
                },
              }}
            />
          )}
          {resolvedCaps.allowTextStyle && !inOverflow("fontSize") && (
            <div className="kdoc-classic-dropdown-wrap">
              <Button
                ref={setTriggerRef("fontSize")}
                type="button"
                variant="ghost"
                size="xs"
                data-classic-toolbar-item="true"
                data-classic-action="font-size"
                aria-label={
                  snapshot.fontSize ? `字号 ${snapshot.fontSize}` : "字号"
                }
                aria-haspopup="menu"
                aria-expanded={!inlineDisabled && openDropdown === "fontSize"}
                aria-disabled={inlineDisabled ? "true" : undefined}
                disabled={inlineDisabled}
                className={`kdoc-classic-select-btn kdoc-classic-select-btn--sm${
                  openDropdown === "fontSize" ? " is-active" : ""
                }`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggleDropdown("fontSize")}
              >
                <span>{snapshot.fontSize || "字号"}</span>
                <EditorIcon
                  name="chevron-down"
                  size={9}
                  className="editor-icon-chevron"
                />
              </Button>
              {openDropdown === "fontSize" && !inlineDisabled && (
                <div
                  ref={activePopoverRef}
                  role="menu"
                  aria-label="字号"
                  data-classic-popover="true"
                  className="kdoc-classic-popover kdoc-classic-popover--compact"
                  style={popoverStyle}
                  onKeyDown={handleMenuKeyDown}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    role="menuitem"
                    aria-pressed={!snapshot.fontSize}
                    className={`kdoc-classic-menu-item${
                      !snapshot.fontSize ? " is-active" : ""
                    }`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      handleApplyTextStyle({ fontSize: null });
                      setOpenDropdown(null);
                    }}
                  >
                    默认字号
                  </Button>
                  {fontSizeOptions.map((size) => {
                    const active = snapshot.fontSize === String(size);
                    return (
                      <Button
                        key={size}
                        type="button"
                        variant="ghost"
                        size="xs"
                        role="menuitem"
                        aria-pressed={active}
                        className={`kdoc-classic-menu-item${
                          active ? " is-active" : ""
                        }`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          handleApplyTextStyle({ fontSize: size });
                          setOpenDropdown(null);
                        }}
                      >
                        {size}px
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {!inOverflow("clearFormat") && (
            <IconButton
              icon="clear-format"
              label="清除格式"
              title="清除文字格式"
              data-classic-toolbar-item="true"
              data-classic-action="clear-format"
              disabled={inlineDisabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => clearClassicFormatting(editor)}
            />
          )}
        </div>

        {/* 4. 段落排版：对齐 & 缩进 */}
        {(!inOverflow("align") ||
          !inOverflow("indentDecrease") ||
          !inOverflow("indentIncrease")) && (
          <>
            <span className="kdoc-classic-sep" aria-hidden="true" />
            <div
              className="kdoc-classic-group"
              role="group"
              aria-label="段落排版"
            >
              {!inOverflow("align") && (
                <div className="kdoc-classic-dropdown-wrap">
                  <IconButton
                    ref={setTriggerRef("align")}
                    icon={ALIGN_ICONS[alignActive]}
                    label="对齐方式"
                    title={
                      alignDisabled
                        ? "仅段落和标题支持对齐"
                        : `对齐：${blockAlignLabels[alignActive]}`
                    }
                    withChevron
                    data-classic-toolbar-item="true"
                    data-classic-action="align"
                    disabled={alignDisabled}
                    aria-haspopup="menu"
                    aria-expanded={!alignDisabled && openDropdown === "align"}
                    className={
                      openDropdown === "align" ? "is-active" : undefined
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => toggleDropdown("align")}
                  />
                  {openDropdown === "align" && !alignDisabled && (
                    <div
                      ref={activePopoverRef}
                      role="menu"
                      aria-label="对齐方式"
                      data-classic-popover="true"
                      className="kdoc-classic-popover"
                      style={popoverStyle}
                      onKeyDown={handleMenuKeyDown}
                    >
                      {blockAligns.map((align) => {
                        const active = snapshot.currentAlign === align;
                        return (
                          <Button
                            key={align}
                            type="button"
                            variant="ghost"
                            size="xs"
                            role="menuitem"
                            aria-pressed={active}
                            data-classic-align={align}
                            className={`kdoc-classic-menu-item${
                              active ? " is-active" : ""
                            }`}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => handleAlign(align)}
                          >
                            <EditorIcon name={ALIGN_ICONS[align]} size={14} />
                            <span>{blockAlignLabels[align]}</span>
                          </Button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              {!inOverflow("indentDecrease") && (
                <IconButton
                  icon="indent-decrease"
                  label="减少缩进"
                  title={
                    alignDisabled
                      ? "仅段落和标题支持缩进"
                      : "减少缩进 (Cmd/Ctrl+[)"
                  }
                  data-classic-toolbar-item="true"
                  data-classic-action="indent-decrease"
                  disabled={alignDisabled || snapshot.currentIndent <= 0}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleIndent(-1)}
                />
              )}
              {!inOverflow("indentIncrease") && (
                <IconButton
                  icon="indent-increase"
                  label="增加缩进"
                  title={
                    alignDisabled
                      ? "仅段落和标题支持缩进"
                      : "增加缩进 (Cmd/Ctrl+])"
                  }
                  data-classic-toolbar-item="true"
                  data-classic-action="indent-increase"
                  disabled={alignDisabled || snapshot.currentIndent >= 6}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleIndent(1)}
                />
              )}
            </div>
          </>
        )}

        {/* 5. 列表与基础块 */}
        {(resolvedCaps.allowBulletList ||
          (resolvedCaps.allowOrderedList && !inOverflow("orderedList")) ||
          (resolvedCaps.allowTaskList && !inOverflow("taskList")) ||
          (resolvedCaps.allowBlockquote && !inOverflow("blockquote")) ||
          (resolvedCaps.allowHorizontalRule &&
            !inOverflow("horizontalRule"))) && (
          <>
            <span className="kdoc-classic-sep" aria-hidden="true" />
            <div
              className="kdoc-classic-group"
              role="group"
              aria-label="列表与基础块"
            >
              {resolvedCaps.allowBulletList && (
                <IconButton
                  icon="bullet-list"
                  label="无序列表"
                  title={
                    snapshot.gates.bulletList.reason ??
                    "无序列表 (Cmd/Ctrl+Shift+8)"
                  }
                  data-classic-toolbar-item="true"
                  data-classic-action="bulletList"
                  pressed={snapshot.activeBlocks.bulletList}
                  disabled={!snapshot.gates.bulletList.enabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleConvert("bulletList")}
                />
              )}
              {resolvedCaps.allowOrderedList && !inOverflow("orderedList") && (
                <IconButton
                  icon="ordered-list"
                  label="有序列表"
                  title={
                    snapshot.gates.orderedList.reason ??
                    "有序列表 (Cmd/Ctrl+Shift+7)"
                  }
                  data-classic-toolbar-item="true"
                  data-classic-action="orderedList"
                  pressed={snapshot.activeBlocks.orderedList}
                  disabled={!snapshot.gates.orderedList.enabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleConvert("orderedList")}
                />
              )}
              {resolvedCaps.allowTaskList && !inOverflow("taskList") && (
                <IconButton
                  icon="task-list"
                  label="任务列表"
                  title={
                    snapshot.gates.taskList.reason ??
                    "任务列表 (Cmd/Ctrl+Shift+9)"
                  }
                  data-classic-toolbar-item="true"
                  data-classic-action="taskList"
                  pressed={snapshot.activeBlocks.taskList}
                  disabled={!snapshot.gates.taskList.enabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleConvert("taskList")}
                />
              )}
              {resolvedCaps.allowBlockquote && !inOverflow("blockquote") && (
                <IconButton
                  icon="quote"
                  label="引用"
                  title={
                    snapshot.gates.blockquote.reason ??
                    "引用块 (Cmd/Ctrl+Shift+B)"
                  }
                  data-classic-toolbar-item="true"
                  data-classic-action="blockquote"
                  pressed={snapshot.activeBlocks.blockquote}
                  disabled={!snapshot.gates.blockquote.enabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleConvert("blockquote")}
                />
              )}
              {resolvedCaps.allowHorizontalRule &&
                !inOverflow("horizontalRule") && (
                  <IconButton
                    icon="divider"
                    label="分割线"
                    title={snapshot.gates.horizontalRule.reason ?? "插入分割线"}
                    data-classic-toolbar-item="true"
                    data-classic-action="horizontalRule"
                    disabled={!snapshot.gates.horizontalRule.enabled}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onInsertKind("horizontalRule")}
                  />
                )}
            </div>
          </>
        )}

        {/* 6. 媒体、链接与表格 */}
        {(resolvedCaps.allowLink ||
          resolvedCaps.allowImage ||
          resolvedCaps.allowTable) && (
          <>
            <span className="kdoc-classic-sep" aria-hidden="true" />
            <div
              className="kdoc-classic-group"
              role="group"
              aria-label="媒体与表格"
            >
              {resolvedCaps.allowLink && (
                <IconButton
                  icon="link"
                  label="链接"
                  title={
                    snapshot.hasDocumentLink
                      ? "文档引用链接不可转为普通外链"
                      : "插入或编辑链接 (Cmd/Ctrl+K)"
                  }
                  data-classic-toolbar-item="true"
                  data-classic-action="link"
                  pressed={snapshot.isLinkActive}
                  disabled={linkDisabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (!linkDisabled) onOpenLinkDialog();
                  }}
                />
              )}
              {resolvedCaps.allowImage &&
                (() => {
                  const imageActions: Array<{
                    mode: "upload" | "picker" | "url";
                    label: string;
                  }> = [];
                  if (resolvedCaps.hasImageUpload) {
                    imageActions.push({ mode: "upload", label: "上传图片…" });
                  }
                  if (resolvedCaps.hasImagePicker) {
                    imageActions.push({
                      mode: "picker",
                      label: "从素材库选择…",
                    });
                  }
                  if (resolvedCaps.hasImageUrl) {
                    imageActions.push({
                      mode: "url",
                      label: "从图片链接插入…",
                    });
                  }
                  const hasMenu = imageActions.length > 1;
                  const noImageAction = imageActions.length === 0;
                  return (
                    <div className="kdoc-classic-dropdown-wrap">
                      <IconButton
                        ref={setTriggerRef("image")}
                        icon="image"
                        label="插入图片"
                        title={
                          noImageAction
                            ? "未配置图片上传或素材库"
                            : (snapshot.gates.image.reason ?? "插入图片")
                        }
                        withChevron={hasMenu}
                        data-classic-toolbar-item="true"
                        data-classic-action="image"
                        disabled={
                          !snapshot.gates.image.enabled || noImageAction
                        }
                        aria-haspopup={hasMenu ? "menu" : undefined}
                        aria-expanded={
                          hasMenu
                            ? !readOnly && openDropdown === "image"
                            : undefined
                        }
                        className={
                          openDropdown === "image" ? "is-active" : undefined
                        }
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          if (!snapshot.gates.image.enabled || noImageAction)
                            return;
                          if (hasMenu) {
                            toggleDropdown("image");
                          } else {
                            onImageAction?.(imageActions[0].mode);
                          }
                        }}
                      />
                      {openDropdown === "image" && !readOnly && hasMenu && (
                        <div
                          ref={activePopoverRef}
                          role="menu"
                          aria-label="插入图片方式"
                          data-classic-popover="true"
                          className="kdoc-classic-popover"
                          style={popoverStyle}
                          onKeyDown={handleMenuKeyDown}
                        >
                          {imageActions.map((act) => (
                            <Button
                              key={act.mode}
                              type="button"
                              variant="ghost"
                              size="xs"
                              role="menuitem"
                              data-classic-image-action={act.mode}
                              className="kdoc-classic-menu-item"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setOpenDropdown(null);
                                onImageAction?.(act.mode);
                              }}
                            >
                              {act.label}
                            </Button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              {resolvedCaps.allowTable && (
                <div className="kdoc-classic-dropdown-wrap">
                  <IconButton
                    ref={setTriggerRef("table")}
                    icon="table"
                    label="插入表格"
                    title={snapshot.gates.table.reason ?? "插入表格"}
                    withChevron
                    data-classic-toolbar-item="true"
                    data-classic-action="table"
                    disabled={!snapshot.gates.table.enabled}
                    aria-haspopup="dialog"
                    aria-expanded={
                      snapshot.gates.table.enabled && openDropdown === "table"
                    }
                    className={
                      openDropdown === "table" ? "is-active" : undefined
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (snapshot.gates.table.enabled) toggleDropdown("table");
                    }}
                  />
                  {openDropdown === "table" && snapshot.gates.table.enabled && (
                    <div
                      ref={activePopoverRef}
                      data-classic-popover="true"
                      data-placement={
                        popoverStyle?.position === "fixed"
                          ? "floating"
                          : undefined
                      }
                      className="kdoc-classic-popover kdoc-classic-popover--flush"
                      style={popoverStyle}
                    >
                      <TableGridPicker
                        onSelect={(rows, cols) => {
                          onInsertTable(rows, cols);
                          setOpenDropdown(null);
                        }}
                        onClose={() => closeDropdown(true)}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* 7. classic-full「插入组件」分组下拉 */}
        {resolvedCaps.insertComponents.length > 0 &&
          !inOverflow("insertComponents") && (
            <>
              <span className="kdoc-classic-sep" aria-hidden="true" />
              <div className="kdoc-classic-dropdown-wrap">
                <Button
                  ref={setTriggerRef("insertComponents")}
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-classic-toolbar-item="true"
                  data-classic-action="insert-components"
                  data-testid="classic-insert-components-trigger"
                  aria-label="插入组件"
                  aria-haspopup="menu"
                  aria-expanded={
                    !readOnly && openDropdown === "insertComponents"
                  }
                  aria-disabled={readOnly ? "true" : undefined}
                  disabled={readOnly}
                  className={`kdoc-classic-select-btn${
                    openDropdown === "insertComponents" ? " is-active" : ""
                  }`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => toggleDropdown("insertComponents")}
                >
                  <EditorIcon name="plus" size={14} />
                  <span>插入组件</span>
                  <EditorIcon
                    name="chevron-down"
                    size={10}
                    className="editor-icon-chevron"
                  />
                </Button>
                {openDropdown === "insertComponents" && !readOnly && (
                  <div
                    ref={activePopoverRef}
                    role="menu"
                    aria-label="插入组件"
                    data-classic-popover="true"
                    data-testid="classic-insert-components-menu"
                    className="kdoc-classic-popover kdoc-classic-popover--wide"
                    style={popoverStyle}
                    onKeyDown={handleMenuKeyDown}
                  >
                    {resolvedCaps.insertComponents.map((item) => {
                      const gate = snapshot.gates.canInsert(item.kind);
                      const isColumns = item.kind === "columns";
                      const openColumnsFlyout = (rowEl: HTMLElement) => {
                        const popRect =
                          activePopoverRef.current?.getBoundingClientRect();
                        const rowRect = rowEl.getBoundingClientRect();
                        if (!popRect) return;
                        const pickerW = 220;
                        const rightLeft = popRect.right + 6;
                        const left =
                          rightLeft + pickerW <= window.innerWidth - 8
                            ? rightLeft
                            : Math.max(8, popRect.left - pickerW - 6);
                        const top = Math.max(
                          8,
                          Math.min(rowRect.top - 4, window.innerHeight - 136),
                        );
                        setColumnsPickerPos({ top, left });
                      };
                      return (
                        <Button
                          key={item.kind}
                          type="button"
                          variant="ghost"
                          size="xs"
                          role="menuitem"
                          disabled={!gate.enabled}
                          aria-disabled={!gate.enabled ? "true" : undefined}
                          aria-haspopup={isColumns ? "dialog" : undefined}
                          aria-expanded={
                            isColumns ? Boolean(columnsPickerPos) : undefined
                          }
                          title={gate.reason ?? item.label}
                          data-classic-insert-kind={item.kind}
                          className={`kdoc-classic-menu-item${isColumns && columnsPickerPos ? " is-active" : ""}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onMouseEnter={(e) => {
                            if (isColumns && gate.enabled) {
                              openColumnsFlyout(e.currentTarget);
                            } else {
                              setColumnsPickerPos(null);
                            }
                          }}
                          onClick={(e) => {
                            if (!gate.enabled) return;
                            if (isColumns) {
                              openColumnsFlyout(e.currentTarget);
                              return;
                            }
                            setOpenDropdown(null);
                            if (
                              item.kind === "inlineMath" &&
                              onInsertInlineMath
                            ) {
                              onInsertInlineMath();
                            } else {
                              onInsertKind(item.kind);
                            }
                          }}
                        >
                          <EditorIcon
                            name={COMPONENT_ICONS[item.kind] ?? "plus"}
                            size={14}
                          />
                          <span>{item.label}</span>
                          {isColumns && (
                            <span className="kdoc-classic-menu-hint">
                              <EditorIcon name="chevron-right" size={12} />
                            </span>
                          )}
                        </Button>
                      );
                    })}
                  </div>
                )}
                {openDropdown === "insertComponents" &&
                  !readOnly &&
                  columnsPickerPos && (
                    <div
                      data-classic-popover="true"
                      className="kdoc-classic-popover kdoc-classic-popover--flush"
                      style={{
                        position: "fixed",
                        top: columnsPickerPos.top,
                        left: columnsPickerPos.left,
                        zIndex: 50,
                      }}
                    >
                      <ColumnsCountPicker
                        onSelect={(cols) => {
                          onInsertKind(`columns-${cols}`);
                          setColumnsPickerPos(null);
                          setOpenDropdown(null);
                        }}
                        onClose={() => setColumnsPickerPos(null)}
                      />
                    </div>
                  )}
              </div>
            </>
          )}

        {/* 8. AI 写作与批注（仅在宿主启用时呈现） */}
        {((aiEnabled && onOpenAi) || (canAnnotate && onAnnotate)) && (
          <>
            <span className="kdoc-classic-sep" aria-hidden="true" />
            <div
              className="kdoc-classic-group"
              role="group"
              aria-label="AI 与批注"
            >
              {aiEnabled && onOpenAi && (
                <IconButton
                  icon="sparkles"
                  label="AI 写作"
                  title="AI 写作与改写"
                  data-classic-toolbar-item="true"
                  data-classic-action="ai"
                  data-testid="classic-ai-btn"
                  disabled={readOnly}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    if (!readOnly) onOpenAi(e.currentTarget);
                  }}
                />
              )}
              {canAnnotate && onAnnotate && (
                <IconButton
                  icon="comment"
                  label="批注"
                  title="对选中文本或当前块添加批注"
                  data-classic-toolbar-item="true"
                  data-classic-action="annotate"
                  data-testid="classic-annotation-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onAnnotate()}
                />
              )}
            </div>
          </>
        )}

        {/* 9. 窄视口「更多」折叠菜单 */}
        {hasOverflowControls && (
          <>
            <span className="kdoc-classic-sep" aria-hidden="true" />
            <div className="kdoc-classic-dropdown-wrap">
              <IconButton
                ref={setTriggerRef("more")}
                icon="more-horizontal"
                label="更多工具"
                title="更多格式与插入工具"
                data-classic-toolbar-item="true"
                data-classic-action="more"
                data-testid="classic-toolbar-more"
                disabled={readOnly}
                aria-haspopup="menu"
                aria-expanded={!readOnly && openDropdown === "more"}
                className={openDropdown === "more" ? "is-active" : undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggleDropdown("more")}
              />
              {openDropdown === "more" && !readOnly && (
                <div
                  ref={activePopoverRef}
                  role="menu"
                  aria-label="更多工具"
                  data-classic-popover="true"
                  data-testid="classic-toolbar-more-menu"
                  className="kdoc-classic-popover kdoc-classic-popover--right kdoc-classic-popover--wide"
                  style={popoverStyle}
                  onKeyDown={handleMenuKeyDown}
                >
                  {inOverflow("underline") && resolvedCaps.allowUnderline && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      role="menuitem"
                      disabled={inlineDisabled}
                      aria-disabled={inlineDisabled ? "true" : undefined}
                      aria-pressed={snapshot.activeMarks.underline}
                      className={`kdoc-classic-menu-item${
                        snapshot.activeMarks.underline ? " is-active" : ""
                      }`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        handleToggleMark("underline");
                        setOpenDropdown(null);
                      }}
                    >
                      <EditorIcon name="underline" size={14} />
                      <span>下划线</span>
                    </Button>
                  )}
                  {inOverflow("strike") && resolvedCaps.allowStrike && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      role="menuitem"
                      disabled={inlineDisabled}
                      aria-disabled={inlineDisabled ? "true" : undefined}
                      aria-pressed={snapshot.activeMarks.strike}
                      className={`kdoc-classic-menu-item${
                        snapshot.activeMarks.strike ? " is-active" : ""
                      }`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        handleToggleMark("strike");
                        setOpenDropdown(null);
                      }}
                    >
                      <EditorIcon name="strikethrough" size={14} />
                      <span>删除线</span>
                    </Button>
                  )}
                  {inOverflow("code") && resolvedCaps.allowInlineCode && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      role="menuitem"
                      disabled={inlineDisabled}
                      aria-disabled={inlineDisabled ? "true" : undefined}
                      aria-pressed={snapshot.activeMarks.code}
                      className={`kdoc-classic-menu-item${
                        snapshot.activeMarks.code ? " is-active" : ""
                      }`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        handleToggleMark("code");
                        setOpenDropdown(null);
                      }}
                    >
                      <EditorIcon name="code" size={14} />
                      <span>行内代码</span>
                    </Button>
                  )}
                  {inOverflow("clearFormat") && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      role="menuitem"
                      disabled={inlineDisabled}
                      aria-disabled={inlineDisabled ? "true" : undefined}
                      className="kdoc-classic-menu-item"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        clearClassicFormatting(editor);
                        setOpenDropdown(null);
                      }}
                    >
                      <EditorIcon name="clear-format" size={14} />
                      <span>清除格式</span>
                    </Button>
                  )}
                  {inOverflow("fontSize") && resolvedCaps.allowTextStyle && (
                    <div className="kdoc-classic-more-section">
                      <div className="kdoc-classic-more-label">字号</div>
                      <div className="kdoc-classic-more-pills">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          role="menuitem"
                          disabled={inlineDisabled}
                          aria-pressed={!snapshot.fontSize}
                          className={`kdoc-classic-pill${
                            !snapshot.fontSize ? " is-active" : ""
                          }`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            handleApplyTextStyle({ fontSize: null });
                            setOpenDropdown(null);
                          }}
                        >
                          默认
                        </Button>
                        {fontSizeOptions.map((size) => (
                          <Button
                            key={size}
                            type="button"
                            variant="ghost"
                            size="xs"
                            role="menuitem"
                            disabled={inlineDisabled}
                            aria-pressed={snapshot.fontSize === String(size)}
                            className={`kdoc-classic-pill${
                              snapshot.fontSize === String(size)
                                ? " is-active"
                                : ""
                            }`}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              handleApplyTextStyle({ fontSize: size });
                              setOpenDropdown(null);
                            }}
                          >
                            {size}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                  {inOverflow("align") && (
                    <div className="kdoc-classic-more-section">
                      <div className="kdoc-classic-more-label">对齐</div>
                      <div className="kdoc-classic-more-pills">
                        {blockAligns.map((align) => (
                          <Button
                            key={align}
                            type="button"
                            variant="ghost"
                            size="xs"
                            role="menuitem"
                            disabled={alignDisabled}
                            aria-disabled={alignDisabled ? "true" : undefined}
                            aria-pressed={snapshot.currentAlign === align}
                            title={blockAlignLabels[align]}
                            className={`kdoc-classic-pill${
                              snapshot.currentAlign === align
                                ? " is-active"
                                : ""
                            }`}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => handleAlign(align)}
                          >
                            <EditorIcon name={ALIGN_ICONS[align]} size={13} />
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                  {inOverflow("indentDecrease") && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      role="menuitem"
                      disabled={alignDisabled || snapshot.currentIndent <= 0}
                      className="kdoc-classic-menu-item"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        handleIndent(-1);
                        setOpenDropdown(null);
                      }}
                    >
                      <EditorIcon name="indent-decrease" size={14} />
                      <span>减少缩进</span>
                    </Button>
                  )}
                  {inOverflow("indentIncrease") && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      role="menuitem"
                      disabled={alignDisabled || snapshot.currentIndent >= 6}
                      className="kdoc-classic-menu-item"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        handleIndent(1);
                        setOpenDropdown(null);
                      }}
                    >
                      <EditorIcon name="indent-increase" size={14} />
                      <span>增加缩进</span>
                    </Button>
                  )}
                  {inOverflow("orderedList") &&
                    resolvedCaps.allowOrderedList && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        role="menuitem"
                        disabled={!snapshot.gates.orderedList.enabled}
                        aria-disabled={
                          !snapshot.gates.orderedList.enabled
                            ? "true"
                            : undefined
                        }
                        aria-pressed={snapshot.activeBlocks.orderedList}
                        title={snapshot.gates.orderedList.reason ?? "有序列表"}
                        className={`kdoc-classic-menu-item${
                          snapshot.activeBlocks.orderedList ? " is-active" : ""
                        }`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleConvert("orderedList")}
                      >
                        <EditorIcon name="ordered-list" size={14} />
                        <span>有序列表</span>
                      </Button>
                    )}
                  {inOverflow("taskList") && resolvedCaps.allowTaskList && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      role="menuitem"
                      disabled={!snapshot.gates.taskList.enabled}
                      aria-disabled={
                        !snapshot.gates.taskList.enabled ? "true" : undefined
                      }
                      aria-pressed={snapshot.activeBlocks.taskList}
                      title={snapshot.gates.taskList.reason ?? "任务列表"}
                      className={`kdoc-classic-menu-item${
                        snapshot.activeBlocks.taskList ? " is-active" : ""
                      }`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleConvert("taskList")}
                    >
                      <EditorIcon name="task-list" size={14} />
                      <span>任务列表</span>
                    </Button>
                  )}
                  {inOverflow("blockquote") && resolvedCaps.allowBlockquote && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      role="menuitem"
                      disabled={!snapshot.gates.blockquote.enabled}
                      aria-disabled={
                        !snapshot.gates.blockquote.enabled ? "true" : undefined
                      }
                      aria-pressed={snapshot.activeBlocks.blockquote}
                      title={snapshot.gates.blockquote.reason ?? "引用"}
                      className={`kdoc-classic-menu-item${
                        snapshot.activeBlocks.blockquote ? " is-active" : ""
                      }`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleConvert("blockquote")}
                    >
                      <EditorIcon name="quote" size={14} />
                      <span>引用</span>
                    </Button>
                  )}
                  {inOverflow("horizontalRule") &&
                    resolvedCaps.allowHorizontalRule && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        role="menuitem"
                        disabled={!snapshot.gates.horizontalRule.enabled}
                        aria-disabled={
                          !snapshot.gates.horizontalRule.enabled
                            ? "true"
                            : undefined
                        }
                        title={
                          snapshot.gates.horizontalRule.reason ?? "插入分割线"
                        }
                        className="kdoc-classic-menu-item"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          onInsertKind("horizontalRule");
                          setOpenDropdown(null);
                        }}
                      >
                        <EditorIcon name="divider" size={14} />
                        <span>分割线</span>
                      </Button>
                    )}
                  {inOverflow("insertComponents") &&
                    resolvedCaps.insertComponents.length > 0 && (
                      <div className="kdoc-classic-more-section">
                        <div className="kdoc-classic-more-label">插入组件</div>
                        {resolvedCaps.insertComponents.map((item) => {
                          const gate = snapshot.gates.canInsert(item.kind);
                          return (
                            <Button
                              key={item.kind}
                              type="button"
                              variant="ghost"
                              size="xs"
                              role="menuitem"
                              disabled={!gate.enabled}
                              aria-disabled={!gate.enabled ? "true" : undefined}
                              title={gate.reason ?? item.label}
                              data-classic-insert-kind={item.kind}
                              className="kdoc-classic-menu-item"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                if (!gate.enabled) return;
                                setOpenDropdown(null);
                                if (
                                  item.kind === "inlineMath" &&
                                  onInsertInlineMath
                                ) {
                                  onInsertInlineMath();
                                } else {
                                  onInsertKind(item.kind);
                                }
                              }}
                            >
                              <EditorIcon
                                name={COMPONENT_ICONS[item.kind] ?? "plus"}
                                size={14}
                              />
                              <span>{item.label}</span>
                            </Button>
                          );
                        })}
                      </div>
                    )}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* 经典上下文快捷条：表格行列合并删表 / 选中图片 / 结构容器设置 */}
      {showContextBar && (
        <div className="kdoc-classic-context-bar">
          {showTableBar && snapshot.table && (
            <div
              className="kdoc-classic-table-bar"
              role="toolbar"
              aria-label="表格快捷操作"
              data-testid="classic-table-bar"
            >
              <span className="kdoc-classic-context-label">表格</span>
              <IconButton
                icon="table-row-above"
                label="上方插入行"
                title="上方插入行 (Cmd/Ctrl+Alt+↑)"
                data-classic-table-action="row-above"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertTableRowAbove(editor)}
              />
              <IconButton
                icon="table-row-below"
                label="下方插入行"
                title="下方插入行 (Cmd/Ctrl+Enter)"
                data-classic-table-action="row-below"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertTableRowBelow(editor)}
              />
              <IconButton
                icon="table-row-delete"
                label="删除当前行"
                title={
                  (snapshot.table.metrics?.rows ?? 0) <= 1
                    ? "表格至少保留 1 行"
                    : "删除当前行 (Cmd/Ctrl+Alt+Backspace)"
                }
                data-classic-table-action="row-delete"
                disabled={(snapshot.table.metrics?.rows ?? 0) <= 1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => deleteTableRow(editor)}
              />
              <span className="kdoc-classic-sep" aria-hidden="true" />
              <IconButton
                icon="table-col-before"
                label="左侧插入列"
                title="左侧插入列 (Cmd/Ctrl+Alt+←)"
                data-classic-table-action="col-before"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertTableColumnBefore(editor)}
              />
              <IconButton
                icon="table-col-after"
                label="右侧插入列"
                title="右侧插入列 (Cmd/Ctrl+Alt+→)"
                data-classic-table-action="col-after"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertTableColumnAfter(editor)}
              />
              <IconButton
                icon="table-col-delete"
                label="删除当前列"
                title={
                  (snapshot.table.metrics?.cols ?? 0) <= 1
                    ? "表格至少保留 1 列"
                    : "删除当前列 (Cmd/Ctrl+Alt+Shift+Backspace)"
                }
                data-classic-table-action="col-delete"
                disabled={(snapshot.table.metrics?.cols ?? 0) <= 1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => deleteTableColumn(editor)}
              />
              <span className="kdoc-classic-sep" aria-hidden="true" />
              <IconButton
                icon="merge-cells"
                label="合并单元格"
                title="合并选中单元格 (Cmd/Ctrl+Alt+M)"
                data-classic-table-action="merge-cells"
                disabled={!snapshot.table.canMerge}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => mergeTableCells(editor)}
              />
              <IconButton
                icon="split-cells"
                label="拆分单元格"
                title="拆分合并单元格 (Cmd/Ctrl+Alt+Shift+M)"
                data-classic-table-action="split-cells"
                disabled={!snapshot.table.canSplit}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => splitTableCells(editor)}
              />
              <span className="kdoc-classic-sep" aria-hidden="true" />
              <IconButton
                icon="table-header-row"
                label="切换表头行"
                title="切换首行是否为表头行"
                data-classic-table-action="header-row"
                pressed={Boolean(snapshot.table.metrics?.headerRow)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggleTableHeaderRow(editor)}
              />
              <IconButton
                icon="table-header-column"
                label="切换表头列"
                title="切换首列是否为表头列"
                data-classic-table-action="header-col"
                pressed={Boolean(snapshot.table.metrics?.headerCol)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggleTableHeaderColumn(editor)}
              />
              <IconButton
                icon="columns-even"
                label="均分列宽"
                title="均分表格各列宽度"
                data-classic-table-action="distribute-columns"
                disabled={snapshot.table.tablePos === null}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (
                    snapshot.table?.tablePos !== null &&
                    snapshot.table?.tablePos !== undefined
                  ) {
                    distributeTableColumnsEvenly(
                      editor,
                      snapshot.table.tablePos,
                    );
                  }
                }}
              />
              <FillColorControl
                color={snapshot.table.cellBg}
                opacity={snapshot.table.cellBgOpacity}
                onColor={(hex, opacity) =>
                  setCellBackground(hex, hex ? opacity : null)(editor)
                }
                onOpacity={(opacity) =>
                  setCellBackground(
                    snapshot.table?.cellBg || null,
                    opacity,
                  )(editor)
                }
              />
              <BorderControl
                value={snapshot.table.cellBorder}
                onChange={(next) => setCellBorder(next)(editor)}
                onReset={() => setCellBorder(UNSET_BORDER)(editor)}
                label="单元格边框"
              />
              <span className="kdoc-classic-sep" aria-hidden="true" />
              <IconButton
                icon="trash"
                label="删除整个表格"
                title="删除整个表格（支持 Cmd/Ctrl+Z 一步撤销）"
                tone="danger"
                data-classic-table-action="remove-table"
                data-testid="classic-table-remove"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => removeTable(editor)}
              />
            </div>
          )}

          {showImageBar && snapshot.selectedImage && (
            <div
              className="kdoc-classic-table-bar"
              role="toolbar"
              aria-label="图片操作"
              data-testid="classic-image-bar"
            >
              <span className="kdoc-classic-context-label">图片</span>
              {imageCropEnabled &&
                snapshot.selectedImage.assetId &&
                onImageCrop && (
                  <IconButton
                    icon="crop"
                    label="裁剪"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (snapshot.selectedImage?.assetId) {
                        onImageCrop({
                          assetId: snapshot.selectedImage.assetId,
                          altText: snapshot.selectedImage.altText,
                          blockId: snapshot.selectedImage.id,
                        });
                      }
                    }}
                  />
                )}
              {onImageEditCaption && (
                <IconButton
                  icon="edit"
                  label="编辑描述"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (snapshot.selectedImage?.id) {
                      onImageEditCaption(snapshot.selectedImage.id);
                    }
                  }}
                />
              )}
              {imageAligns.map((align: ImageAlign) => {
                const current = imageAlignOf(snapshot.selectedImage?.align);
                return (
                  <IconButton
                    key={align}
                    icon={`align-${align}`}
                    label={imageAlignLabels[align]}
                    title={`图片${imageAlignLabels[align]}`}
                    pressed={current === align}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      editor.commands.updateAttributes("image", {
                        align: imageAlignAttr(align),
                      })
                    }
                  />
                );
              })}
              {canAnnotate && onAnnotateBlock && snapshot.selectedImage.id && (
                <IconButton
                  icon="comment"
                  label="添加批注"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (snapshot.selectedImage?.id) {
                      onAnnotateBlock(snapshot.selectedImage.id);
                    }
                  }}
                />
              )}
              <IconButton
                icon="trash"
                label="删除图片"
                tone="danger"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const pos =
                    editor.state.selection instanceof NodeSelection
                      ? editor.state.selection.from
                      : selectionDeepestBlockPos(editor);
                  const delTr = deleteBlockTransaction(editor.state, pos);
                  if (delTr) editor.view.dispatch(delTr);
                }}
              />
            </div>
          )}

          {contextualNode && (
            <div className="kdoc-classic-contextual-slot">{contextualNode}</div>
          )}
        </div>
      )}
    </div>
  );
}
