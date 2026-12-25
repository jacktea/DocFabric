import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import {
  blockAlignLabels,
  blockAligns,
  CONVERT_GRID_ENTRIES,
  groupInsertItems,
  MAX_INDENT,
  type BlockAlign,
  type BlockConvertTarget,
  type BlockInsertPlacement,
  type BorderState,
  type InsertMenuEntry,
} from "../../core/index.ts";
import { getActiveElementInRoot } from "../../core/domRoot.ts";
import { Button } from "./EditorPrimitives.tsx";
import { BorderPanelContent } from "./BorderPanel.tsx";
import { EditorIcon, type EditorIconName } from "./EditorIcon.tsx";
import { TableGridPicker } from "./TableGridPicker.tsx";
import { ColumnsCountPicker } from "./ColumnsCountPicker.tsx";

export type BlockHandleMenuMode = "insert" | "block";
type BlockSubmenuKind =
  "align-indent" | "table-border" | "insert-above" | "insert-below" | null;

export interface TableMenuControls {
  headerRow: boolean;
  headerCol: boolean;
  border: BorderState;
  onToggleHeaderRow: () => void;
  onToggleHeaderColumn: () => void;
  onDistributeColumns: () => void;
  onSetBorder: (border: BorderState) => void;
  onResetBorder: () => void;
}

export interface BlockHandleMenuProps {
  mode: BlockHandleMenuMode;
  menuRef: RefObject<HTMLDivElement | null>;
  anchor: { top: number; left: number; flipTop: number } | null;
  scrollMaxHeight?: number;
  insertItems: readonly (readonly [string, string])[];
  convertible: boolean;
  allowedConvertTargets: ReadonlySet<BlockConvertTarget>;
  isCurrentConvertTarget: (target: BlockConvertTarget) => boolean;
  isToggleConvertTarget?: (target: BlockConvertTarget) => boolean;
  formattable: boolean;
  currentAlign: BlockAlign;
  currentIndent: number;
  tableControls?: TableMenuControls | null;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  canMove?: boolean;
  canInsertBefore?: boolean;
  canInsertAfter?: boolean;
  aiEnabled?: boolean;
  canAnnotate?: boolean;
  onOpenAi?: () => void;
  onAnnotateBlock?: () => void;
  onClose: () => void;
  onInsert: (
    kind: string,
    forceAfter: boolean,
    placement?: BlockInsertPlacement,
  ) => void;
  onInsertTable: (
    rows: number,
    cols: number,
    forceAfter: boolean,
    placement?: BlockInsertPlacement,
  ) => void;
  onInsertColumns?: (
    cols: number,
    forceAfter: boolean,
    placement?: BlockInsertPlacement,
  ) => void;
  onConvert: (target: BlockConvertTarget) => void;
  onAlign: (align: BlockAlign) => void;
  onIndent: (delta: number) => void;
  onCut: () => void;
  onCopy: () => void;
  onDuplicate: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onCopyLink: () => void;
  onDelete: () => void;
}

const ALIGN_ICONS: Record<BlockAlign, EditorIconName> = {
  left: "align-left",
  center: "align-center",
  right: "align-right",
  justify: "align-justify",
};

function InsertMenuContent({
  basic,
  common,
  forceAfter,
  openPickerKind,
  onHoverNonPicker,
  onOpenPicker,
  onSelectKind,
}: {
  basic: readonly InsertMenuEntry[];
  common: readonly InsertMenuEntry[];
  forceAfter: boolean;
  openPickerKind: "table" | "columns" | null;
  onHoverNonPicker: () => void;
  onOpenPicker: (kind: "table" | "columns", trigger: HTMLElement) => void;
  onSelectKind: (kind: string, forceAfter: boolean) => void;
}) {
  return (
    <>
      {basic.length > 0 && (
        <div className="editor-menu-section">
          <div className="editor-menu-section-title" role="presentation">
            基础
          </div>
          <div className="editor-menu-grid" role="group" aria-label="基础块">
            {basic.map((entry) => (
              <Button
                variant="ghost"
                key={entry.kind}
                type="button"
                role="menuitem"
                className="editor-menu-grid-btn"
                title={entry.label}
                aria-label={entry.label}
                onMouseEnter={onHoverNonPicker}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelectKind(entry.kind, forceAfter)}
              >
                <span
                  className={`editor-menu-item-icon tone-${entry.tone ?? "slate"}`}
                >
                  <EditorIcon name={entry.icon as EditorIconName} size={17} />
                </span>
              </Button>
            ))}
          </div>
        </div>
      )}
      {basic.length > 0 && common.length > 0 && (
        <div className="editor-menu-divider" role="separator" />
      )}
      {common.length > 0 && (
        <div className="editor-menu-section">
          <div className="editor-menu-section-title" role="presentation">
            常用
          </div>
          <div className="editor-menu-list" role="group" aria-label="常用块">
            {common.map((entry) => {
              const pickerKind =
                entry.kind === "table" || entry.kind === "columns"
                  ? entry.kind
                  : null;
              const isPickerOpen =
                pickerKind !== null && openPickerKind === pickerKind;
              return (
                <Button
                  variant="ghost"
                  key={entry.kind}
                  type="button"
                  role="menuitem"
                  aria-haspopup={pickerKind ? "menu" : undefined}
                  aria-expanded={pickerKind ? isPickerOpen : undefined}
                  className={`editor-menu-list-btn${
                    isPickerOpen ? " is-submenu-open" : ""
                  }`}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={(e) => {
                    if (pickerKind) onOpenPicker(pickerKind, e.currentTarget);
                    else onHoverNonPicker();
                  }}
                  onClick={(e) => {
                    if (pickerKind) {
                      onOpenPicker(pickerKind, e.currentTarget);
                      return;
                    }
                    onSelectKind(entry.kind, forceAfter);
                  }}
                >
                  <span
                    className={`editor-menu-item-icon tone-${entry.tone ?? "slate"}`}
                  >
                    <EditorIcon name={entry.icon as EditorIconName} size={16} />
                  </span>
                  <span className="editor-menu-item-label">{entry.label}</span>
                  {entry.hasSubmenu && (
                    <span className="editor-menu-item-chevron">
                      <EditorIcon name="chevron-right" size={14} />
                    </span>
                  )}
                </Button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

/** 保持浮层在画布与视口范围内，空间不足时自动左翻或上移。 */
function placeFlyoutRelative(
  flyout: HTMLElement,
  anchorRow: HTMLElement | null,
  panel: HTMLElement,
) {
  const boundsEl = panel.closest<HTMLElement>(".editor-canvas");
  const bounds = boundsEl?.getBoundingClientRect() ?? {
    left: 8,
    top: 8,
    right: window.innerWidth - 8,
    bottom: window.innerHeight - 8,
  };
  const maxRight = Math.min(bounds.right, window.innerWidth - 8);
  const minLeft = Math.max(bounds.left, 8);
  const maxBottom = Math.min(bounds.bottom, window.innerHeight - 8);
  const minTop = Math.max(bounds.top, 8);

  const panelRect = panel.getBoundingClientRect();
  const rowRect = anchorRow?.getBoundingClientRect();
  const scrollEl = flyout.querySelector<HTMLElement>(".editor-menu-scroll");
  if (scrollEl) scrollEl.style.maxHeight = "";
  let flyoutHeight = flyout.offsetHeight;
  const availHeight = Math.max(80, Math.floor(maxBottom - minTop));
  if (scrollEl && flyoutHeight > availHeight && availHeight >= 80) {
    const chromeHeight = Math.max(0, flyoutHeight - scrollEl.offsetHeight);
    scrollEl.style.maxHeight = `${Math.max(80, availHeight - chromeHeight)}px`;
    flyoutHeight = flyout.offsetHeight;
  }
  let topOffset = rowRect ? rowRect.top - panelRect.top - 6 : 0;
  const projectedBottom = panelRect.top + topOffset + flyoutHeight;
  if (projectedBottom > maxBottom) {
    topOffset -= projectedBottom - maxBottom;
  }
  if (panelRect.top + topOffset < minTop) {
    topOffset = minTop - panelRect.top;
  }
  flyout.style.top = `${Math.round(topOffset)}px`;

  const flyoutWidth = flyout.offsetWidth;
  if (
    panelRect.right + 6 + flyoutWidth > maxRight &&
    panelRect.left - 6 - flyoutWidth >= minLeft
  ) {
    flyout.style.left = "auto";
    flyout.style.right = "calc(100% + 6px)";
    flyout.dataset.side = "left";
  } else {
    flyout.style.right = "auto";
    flyout.style.left = "calc(100% + 6px)";
    flyout.dataset.side = "right";
  }
}

export function BlockHandleMenu({
  mode,
  menuRef,
  anchor,
  scrollMaxHeight,
  insertItems,
  convertible,
  allowedConvertTargets,
  isCurrentConvertTarget,
  isToggleConvertTarget,
  formattable,
  currentAlign,
  currentIndent,
  tableControls = null,
  canMoveUp,
  canMoveDown,
  canEdit = true,
  canDelete = true,
  canMove = true,
  canInsertBefore = true,
  canInsertAfter = true,
  aiEnabled = false,
  canAnnotate = false,
  onOpenAi,
  onAnnotateBlock,
  onClose,
  onInsert,
  onInsertTable,
  onInsertColumns,
  onConvert,
  onAlign,
  onIndent,
  onCut,
  onCopy,
  onDuplicate,
  onMoveUp,
  onMoveDown,
  onCopyLink,
  onDelete,
}: BlockHandleMenuProps) {
  const [subMenu, setSubMenu] = useState<BlockSubmenuKind>(null);
  const [pickerFlyout, setPickerFlyout] = useState<{
    kind: "table" | "columns";
    forceAfter: boolean;
    placement: BlockInsertPlacement;
    source: "root" | "submenu";
  } | null>(null);

  const subMenuRef = useRef<HTMLDivElement>(null);
  const pickerFlyoutRef = useRef<HTMLDivElement>(null);
  const alignTriggerRef = useRef<HTMLButtonElement>(null);
  const borderTriggerRef = useRef<HTMLButtonElement>(null);
  const insertAboveTriggerRef = useRef<HTMLButtonElement>(null);
  const insertBelowTriggerRef = useRef<HTMLButtonElement>(null);
  const pickerTriggerRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<number>(0);

  const { basic, common } = useMemo(
    () => groupInsertItems(insertItems),
    [insertItems],
  );
  const convertEntries = useMemo(
    () =>
      CONVERT_GRID_ENTRIES.filter((entry) =>
        allowedConvertTargets.has(entry.target),
      ),
    [allowedConvertTargets],
  );

  // 模式切换时重置子菜单与表格/分栏拾取器状态。
  useEffect(() => {
    setSubMenu(null);
    setPickerFlyout(null);
  }, [mode]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  const cancelPendingClose = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = 0;
    }
  };

  const scheduleSubmenuClose = () => {
    cancelPendingClose();
    closeTimerRef.current = window.setTimeout(() => {
      setSubMenu(null);
      setPickerFlyout(null);
    }, 110);
  };

  useLayoutEffect(() => {
    const panel = menuRef.current;
    const sub = subMenuRef.current;
    if (!panel || !sub || !subMenu) return;
    const trigger =
      subMenu === "align-indent"
        ? alignTriggerRef.current
        : subMenu === "table-border"
          ? borderTriggerRef.current
          : subMenu === "insert-above"
            ? insertAboveTriggerRef.current
            : insertBelowTriggerRef.current;
    placeFlyoutRelative(sub, trigger, panel);
  }, [subMenu, menuRef, basic.length, common.length]);

  useLayoutEffect(() => {
    const flyout = pickerFlyoutRef.current;
    if (!flyout || !pickerFlyout) return;
    const hostPanel =
      pickerFlyout.source === "submenu" ? subMenuRef.current : menuRef.current;
    if (!hostPanel) return;
    placeFlyoutRelative(flyout, pickerTriggerRef.current, hostPanel);
  }, [pickerFlyout, menuRef]);

  const moveFocusIn = (container: HTMLElement | null, delta: 1 | -1) => {
    if (!container) return;
    const buttons = [
      ...container.querySelectorAll<HTMLButtonElement>(
        "button:not([disabled])",
      ),
    ];
    if (buttons.length === 0) return;
    const activeEl = getActiveElementInRoot(container);
    const current =
      activeEl instanceof HTMLButtonElement ? buttons.indexOf(activeEl) : -1;
    const next =
      current === -1
        ? delta === 1
          ? 0
          : buttons.length - 1
        : (current + delta + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  const handleRootKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const activeTarget = e.target as HTMLElement | null;
    const inSub = Boolean(subMenuRef.current?.contains(activeTarget));

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (pickerFlyout) {
        setPickerFlyout(null);
        pickerTriggerRef.current?.focus();
        return;
      }
      if (inSub && subMenu) {
        const trigger =
          subMenu === "align-indent"
            ? alignTriggerRef.current
            : subMenu === "table-border"
              ? borderTriggerRef.current
              : subMenu === "insert-above"
                ? insertAboveTriggerRef.current
                : insertBelowTriggerRef.current;
        setSubMenu(null);
        trigger?.focus();
        return;
      }
      onClose();
      return;
    }

    if (e.key === "ArrowLeft" && inSub && subMenu) {
      e.preventDefault();
      const trigger =
        subMenu === "align-indent"
          ? alignTriggerRef.current
          : subMenu === "table-border"
            ? borderTriggerRef.current
            : subMenu === "insert-above"
              ? insertAboveTriggerRef.current
              : insertBelowTriggerRef.current;
      setPickerFlyout(null);
      setSubMenu(null);
      trigger?.focus();
      return;
    }

    if (e.key === "ArrowRight" && !inSub) {
      if (activeTarget === alignTriggerRef.current) {
        e.preventDefault();
        setSubMenu("align-indent");
        requestAnimationFrame(() =>
          subMenuRef.current
            ?.querySelector<HTMLButtonElement>("button:not([disabled])")
            ?.focus(),
        );
        return;
      }
      if (activeTarget === borderTriggerRef.current) {
        e.preventDefault();
        setSubMenu("table-border");
        requestAnimationFrame(() =>
          subMenuRef.current
            ?.querySelector<HTMLButtonElement>("button:not([disabled])")
            ?.focus(),
        );
        return;
      }
      if (activeTarget === insertAboveTriggerRef.current) {
        e.preventDefault();
        setSubMenu("insert-above");
        requestAnimationFrame(() =>
          subMenuRef.current
            ?.querySelector<HTMLButtonElement>("button:not([disabled])")
            ?.focus(),
        );
        return;
      }
      if (activeTarget === insertBelowTriggerRef.current) {
        e.preventDefault();
        setSubMenu("insert-below");
        requestAnimationFrame(() =>
          subMenuRef.current
            ?.querySelector<HTMLButtonElement>("button:not([disabled])")
            ?.focus(),
        );
        return;
      }
    }

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const container = inSub ? subMenuRef.current : menuRef.current;
      moveFocusIn(container, e.key === "ArrowDown" ? 1 : -1);
    }
  };

  const openPickerFrom = (
    pickerKind: "table" | "columns",
    trigger: HTMLElement,
    forceAfter: boolean,
    source: "root" | "submenu",
    placement: BlockInsertPlacement = forceAfter ? "after" : "replace",
  ) => {
    cancelPendingClose();
    pickerTriggerRef.current = trigger;
    setPickerFlyout({ kind: pickerKind, forceAfter, placement, source });
  };

  return (
    <div
      className={`editor-menu editor-block-menu editor-block-menu--${mode}`}
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      aria-label={mode === "insert" ? "插入内容" : "块操作"}
      data-menu-mode={mode}
      style={{
        top: anchor?.top ?? 0,
        left: anchor?.left ?? 0,
      }}
      onKeyDown={handleRootKeyDown}
    >
      <div
        className="editor-menu-scroll"
        style={
          scrollMaxHeight !== undefined
            ? { maxHeight: scrollMaxHeight }
            : undefined
        }
      >
        {aiEnabled && canEdit && onOpenAi && (
          <>
            <div className="editor-menu-list">
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                data-testid="block-menu-ai-btn"
                className="editor-menu-list-btn"
                onMouseEnter={scheduleSubmenuClose}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onOpenAi}
              >
                <span className="editor-menu-item-icon tone-indigo">
                  <EditorIcon name="sparkles" size={16} />
                </span>
                <span className="editor-menu-item-label">
                  {mode === "insert"
                    ? "AI 起草 / 续写 / 结构化"
                    : "AI 改写 / 润色 / 结构化"}
                </span>
              </Button>
            </div>
            <div className="editor-menu-divider" role="separator" />
          </>
        )}
        {mode === "insert" ? (
          <InsertMenuContent
            basic={basic}
            common={common}
            forceAfter={false}
            openPickerKind={
              pickerFlyout?.source === "root" ? pickerFlyout.kind : null
            }
            onHoverNonPicker={() => setPickerFlyout(null)}
            onOpenPicker={(pickerKind, trigger) =>
              openPickerFrom(pickerKind, trigger, false, "root")
            }
            onSelectKind={(kind, forceAfter) => onInsert(kind, forceAfter)}
          />
        ) : (
          <>
            {convertible && convertEntries.length > 0 && (
              <>
                <div className="editor-menu-section">
                  <div
                    className="editor-menu-grid"
                    role="group"
                    aria-label="转换为"
                  >
                    {convertEntries.map((entry) => {
                      const active = isCurrentConvertTarget(entry.target);
                      const toggleable = Boolean(
                        isToggleConvertTarget?.(entry.target),
                      );
                      return (
                        <Button
                          variant="ghost"
                          key={entry.target}
                          type="button"
                          role="menuitem"
                          aria-label={entry.label}
                          title={entry.label}
                          aria-pressed={active}
                          disabled={!canEdit || (active && !toggleable)}
                          className={`editor-menu-grid-btn${
                            active ? " is-active" : ""
                          }`}
                          onMouseEnter={scheduleSubmenuClose}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => onConvert(entry.target)}
                        >
                          <span
                            className={`editor-menu-item-icon tone-${entry.tone ?? "slate"}`}
                          >
                            <EditorIcon
                              name={entry.icon as EditorIconName}
                              size={17}
                            />
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                </div>
                <div className="editor-menu-divider" role="separator" />
              </>
            )}

            {formattable && (
              <>
                <div className="editor-menu-list">
                  <Button
                    variant="ghost"
                    ref={alignTriggerRef}
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={canEdit && subMenu === "align-indent"}
                    disabled={!canEdit}
                    className={`editor-menu-list-btn${
                      canEdit && subMenu === "align-indent"
                        ? " is-submenu-open"
                        : ""
                    }`}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => {
                      if (!canEdit) return;
                      cancelPendingClose();
                      setPickerFlyout(null);
                      setSubMenu("align-indent");
                    }}
                    onMouseLeave={scheduleSubmenuClose}
                    onClick={() => {
                      if (!canEdit) return;
                      cancelPendingClose();
                      setPickerFlyout(null);
                      setSubMenu((prev) =>
                        prev === "align-indent" ? null : "align-indent",
                      );
                    }}
                  >
                    <span className="editor-menu-item-icon">
                      <EditorIcon name="align-left" size={16} />
                    </span>
                    <span className="editor-menu-item-label">缩进和对齐</span>
                    <span className="editor-menu-item-chevron">
                      <EditorIcon name="chevron-right" size={14} />
                    </span>
                  </Button>
                </div>
                <div className="editor-menu-divider" role="separator" />
              </>
            )}

            {tableControls && (
              <>
                <div className="editor-menu-list">
                  <Button
                    variant="ghost"
                    type="button"
                    role="switch"
                    aria-checked={tableControls.headerRow}
                    disabled={!canEdit}
                    className="editor-menu-list-btn"
                    onMouseEnter={scheduleSubmenuClose}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={tableControls.onToggleHeaderRow}
                  >
                    <span className="editor-menu-item-icon">
                      <EditorIcon name="table-header-row" size={16} />
                    </span>
                    <span className="editor-menu-item-label">标题行</span>
                    <span
                      className={`editor-menu-switch${tableControls.headerRow ? " is-on" : ""}`}
                      aria-hidden="true"
                    >
                      <span className="editor-menu-switch-thumb" />
                    </span>
                  </Button>
                  <Button
                    variant="ghost"
                    type="button"
                    role="switch"
                    aria-checked={tableControls.headerCol}
                    disabled={!canEdit}
                    className="editor-menu-list-btn"
                    onMouseEnter={scheduleSubmenuClose}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={tableControls.onToggleHeaderColumn}
                  >
                    <span className="editor-menu-item-icon">
                      <EditorIcon name="table-header-column" size={16} />
                    </span>
                    <span className="editor-menu-item-label">标题列</span>
                    <span
                      className={`editor-menu-switch${tableControls.headerCol ? " is-on" : ""}`}
                      aria-hidden="true"
                    >
                      <span className="editor-menu-switch-thumb" />
                    </span>
                  </Button>
                  <Button
                    variant="ghost"
                    type="button"
                    role="menuitem"
                    disabled={!canEdit}
                    className="editor-menu-list-btn"
                    onMouseEnter={scheduleSubmenuClose}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={tableControls.onDistributeColumns}
                  >
                    <span className="editor-menu-item-icon">
                      <EditorIcon name="columns-even" size={16} />
                    </span>
                    <span className="editor-menu-item-label">均分列宽</span>
                  </Button>
                  <Button
                    variant="ghost"
                    ref={borderTriggerRef}
                    type="button"
                    role="menuitem"
                    aria-haspopup="dialog"
                    aria-expanded={canEdit && subMenu === "table-border"}
                    disabled={!canEdit}
                    className={`editor-menu-list-btn${
                      canEdit && subMenu === "table-border"
                        ? " is-submenu-open"
                        : ""
                    }`}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => {
                      if (!canEdit) return;
                      cancelPendingClose();
                      setPickerFlyout(null);
                      setSubMenu("table-border");
                    }}
                    onMouseLeave={scheduleSubmenuClose}
                    onClick={() => {
                      if (!canEdit) return;
                      cancelPendingClose();
                      setPickerFlyout(null);
                      setSubMenu((prev) =>
                        prev === "table-border" ? null : "table-border",
                      );
                    }}
                  >
                    <span className="editor-menu-item-icon">
                      <EditorIcon name="border" size={16} />
                    </span>
                    <span className="editor-menu-item-label">表格边框</span>
                    <span className="editor-menu-item-chevron">
                      <EditorIcon name="chevron-right" size={14} />
                    </span>
                  </Button>
                </div>
                <div className="editor-menu-divider" role="separator" />
              </>
            )}

            <div className="editor-menu-list">
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                disabled={!canEdit || !canDelete}
                className="editor-menu-list-btn"
                onMouseEnter={scheduleSubmenuClose}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onCut}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="scissors" size={16} />
                </span>
                <span className="editor-menu-item-label">剪切</span>
              </Button>
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                className="editor-menu-list-btn"
                onMouseEnter={scheduleSubmenuClose}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onCopy}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="copy" size={16} />
                </span>
                <span className="editor-menu-item-label">复制</span>
              </Button>
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                disabled={!canInsertAfter}
                className="editor-menu-list-btn"
                onMouseEnter={scheduleSubmenuClose}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onDuplicate}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="duplicate" size={16} />
                </span>
                <span className="editor-menu-item-label">创建副本</span>
              </Button>
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                className="editor-menu-list-btn"
                disabled={!canMoveUp || !canMove}
                onMouseEnter={scheduleSubmenuClose}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onMoveUp}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="arrow-up" size={16} />
                </span>
                <span className="editor-menu-item-label">上移</span>
              </Button>
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                className="editor-menu-list-btn"
                disabled={!canMoveDown || !canMove}
                onMouseEnter={scheduleSubmenuClose}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onMoveDown}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="arrow-down" size={16} />
                </span>
                <span className="editor-menu-item-label">下移</span>
              </Button>
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                disabled={!canDelete}
                className="editor-menu-list-btn is-danger"
                onMouseEnter={scheduleSubmenuClose}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onDelete}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="trash" size={16} />
                </span>
                <span className="editor-menu-item-label">删除</span>
              </Button>
            </div>

            <div className="editor-menu-divider" role="separator" />

            <div className="editor-menu-list">
              {canAnnotate && onAnnotateBlock && (
                <Button
                  variant="ghost"
                  type="button"
                  role="menuitem"
                  className="editor-menu-list-btn"
                  data-testid="block-menu-annotate"
                  onMouseEnter={scheduleSubmenuClose}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={onAnnotateBlock}
                >
                  <span className="editor-menu-item-icon">
                    <EditorIcon name="comment" size={16} />
                  </span>
                  <span className="editor-menu-item-label">添加批注</span>
                </Button>
              )}
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                className="editor-menu-list-btn"
                onMouseEnter={scheduleSubmenuClose}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onCopyLink}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="link" size={16} />
                </span>
                <span className="editor-menu-item-label">复制块链接</span>
              </Button>
            </div>

            <div className="editor-menu-divider" role="separator" />

            <div className="editor-menu-list">
              <Button
                variant="ghost"
                ref={insertAboveTriggerRef}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={canInsertBefore && subMenu === "insert-above"}
                disabled={!canInsertBefore}
                className={`editor-menu-list-btn${
                  canInsertBefore && subMenu === "insert-above"
                    ? " is-submenu-open"
                    : ""
                }`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => {
                  if (!canInsertBefore) return;
                  cancelPendingClose();
                  setPickerFlyout(null);
                  setSubMenu("insert-above");
                }}
                onMouseLeave={scheduleSubmenuClose}
                onClick={() => {
                  if (!canInsertBefore) return;
                  cancelPendingClose();
                  setPickerFlyout(null);
                  setSubMenu((prev) =>
                    prev === "insert-above" ? null : "insert-above",
                  );
                }}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="plus-square" size={16} />
                </span>
                <span className="editor-menu-item-label">在上方添加</span>
                <span className="editor-menu-item-chevron">
                  <EditorIcon name="chevron-right" size={14} />
                </span>
              </Button>
              <Button
                variant="ghost"
                ref={insertBelowTriggerRef}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={canInsertAfter && subMenu === "insert-below"}
                disabled={!canInsertAfter}
                className={`editor-menu-list-btn${
                  canInsertAfter && subMenu === "insert-below"
                    ? " is-submenu-open"
                    : ""
                }`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => {
                  if (!canInsertAfter) return;
                  cancelPendingClose();
                  setPickerFlyout(null);
                  setSubMenu("insert-below");
                }}
                onMouseLeave={scheduleSubmenuClose}
                onClick={() => {
                  if (!canInsertAfter) return;
                  cancelPendingClose();
                  setPickerFlyout(null);
                  setSubMenu((prev) =>
                    prev === "insert-below" ? null : "insert-below",
                  );
                }}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="plus-square" size={16} />
                </span>
                <span className="editor-menu-item-label">在下方添加</span>
                <span className="editor-menu-item-chevron">
                  <EditorIcon name="chevron-right" size={14} />
                </span>
              </Button>
            </div>
          </>
        )}
      </div>

      {mode === "block" && subMenu && (
        <div
          ref={subMenuRef}
          className={
            subMenu === "table-border"
              ? "editor-submenu-border"
              : `editor-menu editor-block-menu editor-submenu${
                  subMenu === "align-indent" ? " editor-submenu--compact" : ""
                }`
          }
          role={subMenu === "table-border" ? "dialog" : "menu"}
          aria-label={
            subMenu === "align-indent"
              ? "缩进和对齐"
              : subMenu === "table-border"
                ? "表格边框"
                : subMenu === "insert-above"
                  ? "在上方添加"
                  : "在下方添加"
          }
          data-submenu={subMenu}
          onMouseEnter={cancelPendingClose}
          onMouseLeave={scheduleSubmenuClose}
        >
          {subMenu === "table-border" && tableControls ? (
            <BorderPanelContent
              value={tableControls.border}
              onChange={tableControls.onSetBorder}
              onReset={tableControls.onResetBorder}
              label="表格边框"
            />
          ) : subMenu === "align-indent" ? (
            <div className="editor-menu-list">
              {blockAligns.map((align) => {
                const active = currentAlign === align;
                return (
                  <Button
                    variant="ghost"
                    key={align}
                    type="button"
                    role="menuitem"
                    aria-pressed={active}
                    className={`editor-menu-list-btn${active ? " is-active" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onAlign(align)}
                  >
                    <span className="editor-menu-item-icon">
                      <EditorIcon name={ALIGN_ICONS[align]} size={15} />
                    </span>
                    <span className="editor-menu-item-label">
                      {blockAlignLabels[align]}
                    </span>
                  </Button>
                );
              })}
              <div className="editor-menu-divider" role="separator" />
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                className="editor-menu-list-btn"
                disabled={currentIndent >= MAX_INDENT}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onIndent(1)}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="indent-increase" size={15} />
                </span>
                <span className="editor-menu-item-label">增加缩进</span>
              </Button>
              <Button
                variant="ghost"
                type="button"
                role="menuitem"
                className="editor-menu-list-btn"
                disabled={currentIndent <= 0}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onIndent(-1)}
              >
                <span className="editor-menu-item-icon">
                  <EditorIcon name="indent-decrease" size={15} />
                </span>
                <span className="editor-menu-item-label">减少缩进</span>
              </Button>
            </div>
          ) : (
            <div className="editor-menu-scroll">
              <InsertMenuContent
                basic={basic}
                common={common}
                forceAfter={subMenu === "insert-below"}
                openPickerKind={
                  pickerFlyout?.source === "submenu" ? pickerFlyout.kind : null
                }
                onHoverNonPicker={() => setPickerFlyout(null)}
                onOpenPicker={(pickerKind, trigger) =>
                  openPickerFrom(
                    pickerKind,
                    trigger,
                    subMenu === "insert-below",
                    "submenu",
                    subMenu === "insert-above" ? "before" : "after",
                  )
                }
                onSelectKind={(kind, forceAfter) =>
                  onInsert(
                    kind,
                    forceAfter,
                    subMenu === "insert-above" ? "before" : "after",
                  )
                }
              />
            </div>
          )}

          {pickerFlyout && pickerFlyout.source === "submenu" && (
            <div
              ref={pickerFlyoutRef}
              className={
                pickerFlyout.kind === "columns"
                  ? "editor-submenu-columns"
                  : "editor-submenu-table"
              }
            >
              {pickerFlyout.kind === "table" ? (
                <TableGridPicker
                  onSelect={(rows, cols) => {
                    onInsertTable(
                      rows,
                      cols,
                      pickerFlyout.forceAfter,
                      pickerFlyout.placement,
                    );
                    setPickerFlyout(null);
                  }}
                  onClose={() => setPickerFlyout(null)}
                />
              ) : (
                <ColumnsCountPicker
                  onSelect={(cols) => {
                    if (onInsertColumns) {
                      onInsertColumns(
                        cols,
                        pickerFlyout.forceAfter,
                        pickerFlyout.placement,
                      );
                    } else {
                      onInsert(
                        `columns-${cols}`,
                        pickerFlyout.forceAfter,
                        pickerFlyout.placement,
                      );
                    }
                    setPickerFlyout(null);
                  }}
                  onClose={() => setPickerFlyout(null)}
                />
              )}
            </div>
          )}
        </div>
      )}

      {pickerFlyout && pickerFlyout.source === "root" && (
        <div
          ref={pickerFlyoutRef}
          className={
            pickerFlyout.kind === "columns"
              ? "editor-submenu-columns"
              : "editor-submenu-table"
          }
          onMouseEnter={cancelPendingClose}
        >
          {pickerFlyout.kind === "table" ? (
            <TableGridPicker
              onSelect={(rows, cols) => {
                onInsertTable(rows, cols, pickerFlyout.forceAfter);
                setPickerFlyout(null);
              }}
              onClose={() => setPickerFlyout(null)}
            />
          ) : (
            <ColumnsCountPicker
              onSelect={(cols) => {
                if (onInsertColumns) {
                  onInsertColumns(cols, pickerFlyout.forceAfter);
                } else {
                  onInsert(`columns-${cols}`, pickerFlyout.forceAfter);
                }
                setPickerFlyout(null);
              }}
              onClose={() => setPickerFlyout(null)}
            />
          )}
        </div>
      )}
    </div>
  );
}
