import { useState, useRef, useEffect } from "react";
import type { Editor } from "@tiptap/core";
import { findTable } from "@tiptap/pm/tables";
import {
  canMergeTableCells,
  canSplitTableCells,
  mergeTableCells,
  splitTableCells,
  setCellBackground,
  currentCellBackground,
  currentCellBackgroundOpacity,
  currentCellBorder,
  setCellBorder,
  deleteTableRow,
  deleteTableColumn,
  distributeTableColumnsEvenly,
  isDomNodeVisibleInEditor,
  removeTable,
  tableSelectionKind,
  toggleTableHeaderColumn,
  toggleTableHeaderRow,
} from "../../core/index.ts";
import { UNSET_BORDER } from "../../core/index.ts";
import { highlightColor, isContractOpacity } from "../../core/index.ts";
import { selectionAlign, setAlign, type BlockAlign } from "../../core/index.ts";
import { convertSelectedBlocks } from "../../core/index.ts";
import type { BlockConvertTarget } from "../../core/index.ts";
import { FillColorControl, TextColorControl } from "./ColorPickerPanels.tsx";
import { Button } from "./EditorPrimitives.tsx";
import { BorderControl } from "./BorderPanel.tsx";
import { EditorIcon } from "./EditorIcon.tsx";
import { IconButton } from "./IconButton.tsx";

interface TablePopToolbarProps {
  editor: Editor;
  onDone?: () => void;
  /** 取色浮层（portal）开合：交给父级维持气泡可见并收起编辑器焦点。 */
  onPickerOpenChange?: (open: boolean) => void;
  canAnnotate?: boolean;
  onAnnotateSelection?: () => void;
}

export function TablePopToolbar({
  editor,
  onDone,
  onPickerOpenChange,
  canAnnotate = false,
  onAnnotateSelection,
}: TablePopToolbarProps) {
  const [openDropdown, setOpenDropdown] = useState<
    "type" | "align" | "more" | null
  >(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const isTableVisible = (() => {
    const viewDom = editor.view?.dom;
    if (!viewDom || !viewDom.isConnected) return true;
    try {
      const { $from } = editor.state.selection;
      for (let d = $from.depth; d >= 0; d -= 1) {
        if ($from.node(d).type.name === "table") {
          const dom = editor.view.nodeDOM($from.before(d));
          const tableEl =
            dom instanceof HTMLTableElement
              ? dom
              : dom instanceof HTMLElement
                ? dom.querySelector("table")
                : null;
          if (tableEl) {
            return isDomNodeVisibleInEditor(tableEl, viewDom);
          }
        }
      }
    } catch {
      // 离屏或非标准选区时按可见兜底
    }
    return true;
  })();

  const canMerge = canMergeTableCells(editor.state);
  const canSplit = canSplitTableCells(editor.state);
  const currentBg = currentCellBackground(editor.state);
  const currentBgOpacity = currentCellBackgroundOpacity(editor.state);
  const currentBorder = currentCellBorder(editor.state);
  const selKind = tableSelectionKind(editor.state);
  const tablePos = findTable(editor.state.selection.$from)?.pos ?? null;
  const currentAlign = selectionAlign(editor.state);
  const alignIcon = currentAlign
    ? (
        {
          left: "align-left",
          center: "align-center",
          right: "align-right",
          justify: "align-justify",
        } as const
      )[currentAlign]
    : "align-left";
  const currentTextColor = () => {
    const color = editor.getAttributes("textStyle").color;
    return typeof color === "string" ? color : "";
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

  // 点击外部自动关闭下拉浮层
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpenDropdown(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleMergeOrSplit = () => {
    if (canMerge) {
      mergeTableCells(editor);
      onDone?.();
    } else if (canSplit) {
      splitTableCells(editor);
      onDone?.();
    }
  };

  const handlePickerOpenChange = (open: boolean) => {
    onPickerOpenChange?.(open);
    // 浮层关闭时把焦点交回编辑器（取色过程不抢焦点，避免打断输入/拖拽）。
    if (!open) onDone?.();
  };

  const handleSetType = (target: BlockConvertTarget) => {
    convertSelectedBlocks(editor, target);
    setOpenDropdown(null);
    onDone?.();
  };

  const handleSetAlign = (align: BlockAlign) => {
    const tr = setAlign(editor.state, align);
    if (tr) editor.view.dispatch(tr);
    setOpenDropdown(null);
    onDone?.();
  };

  const handleDeleteCurrent = () => {
    if (selKind?.type === "col") {
      deleteTableColumn(editor);
    } else if (selKind?.type === "row") {
      deleteTableRow(editor);
    } else if (selKind?.type === "all") {
      removeTable(editor);
    } else {
      deleteTableRow(editor);
    }
    onDone?.();
  };

  const deleteTitle =
    selKind?.type === "col"
      ? "删除当前列"
      : selKind?.type === "row"
        ? "删除当前行"
        : selKind?.type === "all"
          ? "删除整个表格"
          : "删除当前行";

  if (!isTableVisible) return null;

  return (
    <div
      ref={containerRef}
      className="table-pop-toolbar editor-floating-toolbar flex items-center space-x-1 py-1 px-2 bg-white border rounded-lg select-none z-30 whitespace-nowrap"
    >
      {/* 单元格合并 / 拆分 (统一图标按钮) */}
      <IconButton
        icon={canSplit ? "split-cells" : "merge-cells"}
        label="合并或拆分单元格"
        title={
          canMerge ? "合并单元格" : canSplit ? "拆分单元格" : "合并/拆分单元格"
        }
        disabled={!canMerge && !canSplit}
        onClick={handleMergeOrSplit}
      />

      {/* 单元格背景（统一取色器：预设 + 独立的自定义取色卡片） */}
      <FillColorControl
        color={currentBg}
        opacity={currentBgOpacity}
        onColor={(hex, opacity) => {
          // 色板保持打开，允许连续试色；透明度随颜色一起写。
          setCellBackground(hex, hex ? opacity : null)(editor);
        }}
        onOpacity={(opacity) => {
          setCellBackground(currentBg || null, opacity)(editor);
        }}
        onOpenChange={handlePickerOpenChange}
      />

      {/* 单元格边框（样式/粗细/颜色/透明度，四边统一） */}
      <BorderControl
        value={currentBorder}
        onChange={(next) => setCellBorder(next)(editor)}
        onReset={() => setCellBorder(UNSET_BORDER)(editor)}
        label="单元格边框"
        onOpenChange={handlePickerOpenChange}
      />

      <span className="w-px h-4 bg-slate-200 mx-0.5" />

      {/* 文字类型 (统一图标 + 下拉) */}
      <div className="relative">
        <IconButton
          icon="text-type"
          label="文本类型"
          withChevron
          aria-expanded={openDropdown === "type"}
          className={openDropdown === "type" ? "is-active" : ""}
          onClick={() =>
            setOpenDropdown(openDropdown === "type" ? null : "type")
          }
        />

        {openDropdown === "type" && (
          <div className="absolute top-full left-0 mt-1.5 bg-popover text-popover-foreground border border-border rounded-lg shadow-lg p-1 z-50 w-max min-w-[92px] flex flex-col gap-0.5 animate-in fade-in zoom-in-95 duration-100">
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-normal transition-colors"
              onClick={() => handleSetType("paragraph")}
            >
              正文
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-semibold transition-colors"
              onClick={() => handleSetType("heading-1")}
            >
              标题 1
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-medium transition-colors"
              onClick={() => handleSetType("heading-2")}
            >
              标题 2
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-medium transition-colors"
              onClick={() => handleSetType("heading-3")}
            >
              标题 3
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-normal transition-colors"
              onClick={() => handleSetType("bulletList")}
            >
              无序列表
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-normal transition-colors"
              onClick={() => handleSetType("orderedList")}
            >
              有序列表
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-normal transition-colors"
              onClick={() => handleSetType("taskList")}
            >
              任务列表
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-mono font-normal transition-colors"
              onClick={() => handleSetType("codeBlock")}
            >
              代码块
            </Button>
          </div>
        )}
      </div>

      {/* 文字对齐 (统一图标 + 下拉) */}
      <div className="relative">
        <IconButton
          icon={alignIcon}
          label="文本对齐"
          withChevron
          aria-expanded={openDropdown === "align"}
          className={openDropdown === "align" ? "is-active" : ""}
          onClick={() =>
            setOpenDropdown(openDropdown === "align" ? null : "align")
          }
        />

        {openDropdown === "align" && (
          <div className="absolute top-full left-0 mt-2 bg-card text-card-foreground border border-border rounded-xl shadow-2xl p-1 z-50 flex gap-1 animate-in fade-in zoom-in-95 duration-100">
            {(
              [
                ["left", "居左", "左对齐"],
                ["center", "居中", "居中对齐"],
                ["right", "居右", "右对齐"],
              ] as const
            ).map(([align, label, title]) => (
              <Button
                variant="ghost"
                key={align}
                type="button"
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors hover:bg-muted ${
                  currentAlign === align
                    ? "bg-accent font-medium text-accent-foreground"
                    : ""
                }`}
                title={title}
                aria-pressed={currentAlign === align}
                onClick={() => handleSetAlign(align)}
              >
                <EditorIcon name={`align-${align}`} size={13} />
                {label}
              </Button>
            ))}
          </div>
        )}
      </div>

      <span className="w-px h-4 bg-border mx-0.5" />

      {/* 加粗 */}
      <IconButton
        icon="bold"
        label="加粗"
        title="加粗 (Ctrl+B)"
        pressed={editor.isActive("bold")}
        onClick={() => {
          editor.chain().focus().toggleMark("bold").run();
          onDone?.();
        }}
      />

      {/* 中划线 */}
      <IconButton
        icon="strikethrough"
        label="中划线"
        pressed={editor.isActive("strike")}
        onClick={() => {
          editor.chain().focus().toggleMark("strike").run();
          onDone?.();
        }}
      />

      {/* 倾斜 */}
      <IconButton
        icon="italic"
        label="倾斜"
        title="倾斜 (Ctrl+I)"
        pressed={editor.isActive("italic")}
        onClick={() => {
          editor.chain().focus().toggleMark("italic").run();
          onDone?.();
        }}
      />

      {/* 下划线 */}
      <IconButton
        icon="underline"
        label="下划线"
        title="下划线 (Ctrl+U)"
        pressed={editor.isActive("underline")}
        onClick={() => {
          editor.chain().focus().toggleMark("underline").run();
          onDone?.();
        }}
      />

      {/* 行内代码 */}
      <IconButton
        icon="code"
        label="行内代码"
        pressed={editor.isActive("code")}
        onClick={() => {
          editor.chain().focus().toggleMark("code").run();
          onDone?.();
        }}
      />

      {/* 文字颜色与背景（统一取色器：预设 + 自定义，见 ColorPickerPanels） */}
      <TextColorControl
        color={currentTextColor()}
        onColor={(hex) => {
          // 不 focus：浮层里的 HEX/RGB 输入和 SV 拖拽不能被编辑器抢焦点。
          editor.chain().setMark("textStyle", { color: hex }).run();
        }}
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
        onOpenChange={handlePickerOpenChange}
      />

      <span className="w-px h-4 bg-slate-200 mx-0.5" />

      {/* 快捷更多操作 (统一图标 + 下拉) */}
      <div className="relative">
        <IconButton
          icon="more-horizontal"
          label="表格更多设置"
          aria-expanded={openDropdown === "more"}
          className={openDropdown === "more" ? "is-active" : ""}
          onClick={() =>
            setOpenDropdown(openDropdown === "more" ? null : "more")
          }
        />

        {openDropdown === "more" && (
          <div
            role="menu"
            aria-label="表格更多设置"
            className="absolute top-full right-0 mt-1.5 bg-popover text-popover-foreground border border-border rounded-lg shadow-lg p-1 z-50 w-max min-w-[104px] flex flex-col gap-0.5 animate-in fade-in zoom-in-95 duration-100"
          >
            <Button
              variant="ghost"
              size="xs"
              type="button"
              role="menuitem"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-normal transition-colors"
              onClick={() => {
                toggleTableHeaderRow(editor);
                setOpenDropdown(null);
                onDone?.();
              }}
            >
              <span>切换表头行</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              role="menuitem"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-normal transition-colors"
              onClick={() => {
                toggleTableHeaderColumn(editor);
                setOpenDropdown(null);
                onDone?.();
              }}
            >
              <span>切换表头列</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              role="menuitem"
              disabled={tablePos === null}
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-normal transition-colors"
              onClick={() => {
                if (tablePos !== null) {
                  distributeTableColumnsEvenly(editor, tablePos);
                }
                setOpenDropdown(null);
                onDone?.();
              }}
            >
              <span>均分列宽</span>
            </Button>
            <div className="h-px bg-border my-0.5" />
            <Button
              variant="ghost"
              size="xs"
              type="button"
              role="menuitem"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-normal transition-colors"
              onClick={() => {
                deleteTableRow(editor);
                setOpenDropdown(null);
                onDone?.();
              }}
            >
              <span>删除当前行</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              role="menuitem"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-muted text-xs font-normal transition-colors"
              onClick={() => {
                deleteTableColumn(editor);
                setOpenDropdown(null);
                onDone?.();
              }}
            >
              <span>删除当前列</span>
            </Button>
            <div className="h-px bg-border my-0.5" />
            <Button
              variant="ghost"
              size="xs"
              type="button"
              role="menuitem"
              className="w-full justify-start h-7 px-2.5 py-1 rounded-md hover:bg-destructive/10 text-destructive text-xs font-medium transition-colors"
              onClick={() => {
                removeTable(editor);
                setOpenDropdown(null);
                onDone?.();
              }}
            >
              <span>删除整个表格</span>
            </Button>
          </div>
        )}
      </div>

      {canAnnotate && onAnnotateSelection && (
        <>
          <span className="w-px h-4 bg-slate-200 mx-0.5" />
          <IconButton
            icon="comment"
            label="划词批注"
            title="对选中文字添加批注"
            data-testid="bubble-annotation-btn"
            onClick={onAnnotateSelection}
          />
        </>
      )}

      <IconButton
        icon="trash"
        label={deleteTitle}
        tone="danger"
        onClick={handleDeleteCurrent}
      />
    </div>
  );
}
