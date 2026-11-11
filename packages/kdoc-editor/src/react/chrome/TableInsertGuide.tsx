import { useEffect, useState, useRef } from "react";
import type { Editor } from "@tiptap/core";
import {
  insertTableColumnAtIndex,
  insertTableRowAtIndex,
  selectTableRow,
  selectTableColumn,
  selectAllTable,
  tableSelectionKind,
  distributeTableColumnsEvenly,
  tableMetrics,
  toggleTableHeaderRow,
  toggleTableHeaderColumn,
  removeTable,
  moveTableRow,
  moveTableColumn,
  currentTableBorder,
  setTableBorder,
} from "../../core/index.ts";
import { UNSET_BORDER } from "../../core/index.ts";
import { BorderPanelContent } from "./BorderPanel.tsx";
import { EditorIcon } from "./EditorIcon.tsx";
import { newBlockId } from "../../core/index.ts";

interface TableInsertGuideProps {
  editor: Editor;
  editorElement: HTMLElement | null;
  onCopyBlockLink?: (blockId: string) => void;
}

interface ColGuide {
  index: number;
  startX: number;
  width: number;
  endX: number;
}

interface RowGuide {
  index: number;
  startY: number;
  height: number;
  endY: number;
}

interface GuideState {
  tablePos: number;
  tableBlockId?: string;
  tableRect: { top: number; left: number; width: number; height: number };
  cols: ColGuide[];
  rows: RowGuide[];
  /** 含合并单元格时禁用列拖拽排序（按列号搬移会破坏 colspan/rowspan 结构）。 */
  canReorderColumns: boolean;
}

export function TableInsertGuide({
  editor,
  editorElement,
  onCopyBlockLink,
}: TableInsertGuideProps) {
  const [guide, setGuide] = useState<GuideState | null>(null);
  const [hoveredCol, setHoveredCol] = useState<number | null>(null);
  const [hoveredRow, setHoveredRow] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [borderOpen, setBorderOpen] = useState(false);
  const [dragCol, setDragCol] = useState<{
    fromIndex: number;
    targetIndex: number;
  } | null>(null);
  const [dragRow, setDragRow] = useState<{
    fromIndex: number;
    targetIndex: number;
  } | null>(null);
  const hoveredTableRef = useRef<HTMLTableElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // 点击外部关闭表格左上角菜单
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setBorderOpen(false);
      }
    };
    if (menuOpen) {
      document.addEventListener("mousedown", handleOutside);
      return () => document.removeEventListener("mousedown", handleOutside);
    }
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen && !borderOpen) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setBorderOpen(false);
      setMenuOpen(false);
    };
    document.addEventListener("keydown", handleKey, true);
    return () => document.removeEventListener("keydown", handleKey, true);
  }, [menuOpen, borderOpen]);

  useEffect(() => {
    if (!editorElement) return;

    const findActiveTable = (): HTMLTableElement | null => {
      if (
        hoveredTableRef.current &&
        editorElement.contains(hoveredTableRef.current)
      ) {
        return hoveredTableRef.current;
      }
      const hovered = editorElement.querySelector(
        ".tiptap table:hover",
      ) as HTMLTableElement | null;
      if (hovered) return hovered;

      if (editor.isActive("table")) {
        const sel = window.getSelection();
        if (sel && sel.anchorNode) {
          const node =
            sel.anchorNode instanceof HTMLElement
              ? sel.anchorNode
              : sel.anchorNode.parentElement;
          const tbl = node?.closest(".tiptap table");
          if (tbl instanceof HTMLTableElement) return tbl;
        }
        // P2-T033：点击表格左上角菜单/内联边框面板会抢走 DOM selection，
        // 但编辑器 state 的 CellSelection 仍在表格内。按 state 祖先回退，
        // 避免改一次外框后整个导轨/菜单因指南找不到表格而卸载。
        try {
          const { $from } = editor.state.selection;
          for (let depth = $from.depth; depth >= 0; depth--) {
            if ($from.node(depth).type.name === "table") {
              const dom = editor.view.nodeDOM($from.before(depth));
              if (dom instanceof HTMLTableElement) return dom;
            }
          }
        } catch {
          // 位置解析失败时保持既有 null 行为。
        }
      }
      return null;
    };

    const updateGuides = () => {
      const tableDOM = findActiveTable();
      if (!tableDOM) {
        setGuide(null);
        return;
      }

      let tablePos = 0;
      let tableBlockId: string | undefined;
      let hasMergedCells = false;
      try {
        const pos = editor.view.posAtDOM(tableDOM, 0);
        const $pos = editor.state.doc.resolve(pos);
        for (let d = $pos.depth; d >= 0; d--) {
          const node = $pos.node(d);
          if (node.type.name === "table") {
            tablePos = $pos.before(d);
            tableBlockId = node.attrs.id;
            node.descendants((child) => {
              if (
                (child.type.name === "tableCell" ||
                  child.type.name === "tableHeader") &&
                ((typeof child.attrs.colspan === "number" &&
                  child.attrs.colspan > 1) ||
                  (typeof child.attrs.rowspan === "number" &&
                    child.attrs.rowspan > 1))
              )
                hasMergedCells = true;
            });
            break;
          }
        }
      } catch {
        // fallback
      }

      const pageRect = editorElement.getBoundingClientRect();
      const tableRect = tableDOM.getBoundingClientRect();

      const relTop = tableRect.top - pageRect.top;
      const relLeft = tableRect.left - pageRect.left;

      const rows = Array.from(tableDOM.rows);
      if (rows.length === 0) {
        setGuide(null);
        return;
      }

      const firstRow = rows[0];
      const cells = Array.from(firstRow.cells);

      // 按 colspan 展开：首行的合并单元格占多个 map 列，导轨必须与 TableMap
      // 的列号一一对应，否则点第 N 段会选中/插入到错误的列。
      const colGuides: ColGuide[] = [];
      let currentX = 0;
      cells.forEach((cell) => {
        const span = Math.max(1, cell.colSpan || 1);
        const per = cell.offsetWidth / span;
        for (let s = 0; s < span; s++) {
          colGuides.push({
            index: colGuides.length,
            startX: currentX,
            width: per,
            endX: currentX + per,
          });
          currentX += per;
        }
      });

      const rowGuides: RowGuide[] = [];
      let currentY = 0;
      rows.forEach((row, idx) => {
        const h = row.offsetHeight;
        rowGuides.push({
          index: idx,
          startY: currentY,
          height: h,
          endY: currentY + h,
        });
        currentY += h;
      });

      setGuide({
        tablePos,
        tableBlockId,
        tableRect: {
          top: relTop,
          left: relLeft,
          width: tableRect.width,
          height: tableRect.height,
        },
        cols: colGuides,
        rows: rowGuides,
        canReorderColumns: !hasMergedCells,
      });
    };

    /**
     * 表格外缘容差：浮层控件分布在表格左/上外侧（顶部圆点行在表头上方
     * ~40px、左上角操作胶囊在左侧 ~88px），指针穿过这些空白区域时仍应保持
     * 该表的浮层，否则从表格移向圆点/按钮时会先卸载、控件永远点不到。
     */
    const GUIDE_ZONE = { top: 56, left: 92, right: 8, bottom: 8 };
    const tableNearPoint = (x: number, y: number): HTMLTableElement | null => {
      let best: HTMLTableElement | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      editorElement
        .querySelectorAll<HTMLTableElement>(".tiptap table")
        .forEach((tbl) => {
          const rect = tbl.getBoundingClientRect();
          const dx =
            x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
          const dy =
            y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
          const withinZone =
            (x < rect.left ? dx <= GUIDE_ZONE.left : dx <= GUIDE_ZONE.right) &&
            (y < rect.top ? dy <= GUIDE_ZONE.top : dy <= GUIDE_ZONE.bottom);
          const distance = Math.max(dx, dy);
          if (withinZone && distance < bestDistance) {
            best = tbl;
            bestDistance = distance;
          }
        });
      return best;
    };

    const handleMouseMove = (e: MouseEvent) => {
      // 指针落在导轨/圆点/按钮（本组件浮层）上时保持当前表格：浮层在表格
      // 外侧，若按"指针下方是否真是 table"判定，从表格移向导轨的瞬间（含
      // 间隙）就会把浮层卸载，导致行/列选择与插入按钮永远点不到。
      if (
        (containerRef.current &&
          e.target instanceof Node &&
          containerRef.current.contains(e.target)) ||
        (headerRef.current &&
          e.target instanceof Node &&
          headerRef.current.contains(e.target))
      )
        return;
      const target = e.target as HTMLElement | null;
      const tbl =
        (target?.closest(".tiptap table") as HTMLTableElement | null) ??
        tableNearPoint(e.clientX, e.clientY);
      if (tbl !== hoveredTableRef.current) {
        hoveredTableRef.current = tbl;
        updateGuides();
      }
    };

    // 指针离开页面时收起浮层（选中态仍由 findActiveTable 的选区回退保留）。
    const handleMouseLeave = () => {
      if (hoveredTableRef.current) {
        hoveredTableRef.current = null;
        updateGuides();
      }
    };

    editorElement.addEventListener("mousemove", handleMouseMove);
    editorElement.addEventListener("mouseleave", handleMouseLeave);
    editor.on("selectionUpdate", updateGuides);
    editor.on("transaction", updateGuides);
    window.addEventListener("resize", updateGuides);
    window.addEventListener("table-column-resizing", updateGuides);

    return () => {
      editorElement.removeEventListener("mousemove", handleMouseMove);
      editorElement.removeEventListener("mouseleave", handleMouseLeave);
      editor.off("selectionUpdate", updateGuides);
      editor.off("transaction", updateGuides);
      window.removeEventListener("resize", updateGuides);
      window.removeEventListener("table-column-resizing", updateGuides);
    };
  }, [editor, editorElement]);

  if (!guide) return null;

  const selKind = tableSelectionKind(editor.state);
  const metrics = tableMetrics(editor.state);

  const handleSelectCol = (colIndex: number) => {
    editor.commands.focus();
    selectTableColumn(editor, guide.tablePos, colIndex);
  };

  const handleSelectRow = (rowIndex: number) => {
    editor.commands.focus();
    selectTableRow(editor, guide.tablePos, rowIndex);
  };

  const handleInsertCol = (colIndex: number) => {
    editor.commands.focus();
    insertTableColumnAtIndex(editor, guide.tablePos, colIndex);
  };

  const handleInsertRow = (rowIndex: number) => {
    editor.commands.focus();
    insertTableRowAtIndex(editor, guide.tablePos, rowIndex);
  };

  const handleColPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    colIndex: number,
  ) => {
    if (e.button !== 0) return;
    const canDrag = guide.canReorderColumns;
    const startX = e.clientX;
    let isDragging = false;

    const onPointerMove = (me: PointerEvent) => {
      if (!canDrag) return;
      const dx = me.clientX - startX;
      if (!isDragging && Math.abs(dx) > 4) {
        isDragging = true;
      }
      if (isDragging && guide && editorElement) {
        const pageLeft = editorElement.getBoundingClientRect().left;
        const relX = me.clientX - pageLeft - guide.tableRect.left;
        let target = guide.cols.length - 1;
        for (let i = 0; i < guide.cols.length; i++) {
          const c = guide.cols[i];
          if (relX < c.startX + c.width / 2) {
            target = i;
            break;
          }
        }
        setDragCol({ fromIndex: colIndex, targetIndex: target });
      }
    };

    const onPointerUp = (ue: PointerEvent) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      if (isDragging && guide && editorElement) {
        const pageLeft = editorElement.getBoundingClientRect().left;
        const relX = ue.clientX - pageLeft - guide.tableRect.left;
        let target = guide.cols.length - 1;
        for (let i = 0; i < guide.cols.length; i++) {
          const c = guide.cols[i];
          if (relX < c.startX + c.width / 2) {
            target = i;
            break;
          }
        }
        if (target !== colIndex) {
          moveTableColumn(editor, guide.tablePos, colIndex, target);
          selectTableColumn(editor, guide.tablePos, target);
        }
        setDragCol(null);
      } else {
        handleSelectCol(colIndex);
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  const handleRowPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    rowIndex: number,
  ) => {
    if (e.button !== 0) return;
    const startY = e.clientY;
    let isDragging = false;

    const onPointerMove = (me: PointerEvent) => {
      const dy = me.clientY - startY;
      if (!isDragging && Math.abs(dy) > 4) {
        isDragging = true;
      }
      if (isDragging && guide && editorElement) {
        const pageTop = editorElement.getBoundingClientRect().top;
        const relY = me.clientY - pageTop - guide.tableRect.top;
        let target = guide.rows.length - 1;
        for (let i = 0; i < guide.rows.length; i++) {
          const r = guide.rows[i];
          if (relY < r.startY + r.height / 2) {
            target = i;
            break;
          }
        }
        setDragRow({ fromIndex: rowIndex, targetIndex: target });
      }
    };

    const onPointerUp = (ue: PointerEvent) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      if (isDragging && guide && editorElement) {
        const pageTop = editorElement.getBoundingClientRect().top;
        const relY = ue.clientY - pageTop - guide.tableRect.top;
        let target = guide.rows.length - 1;
        for (let i = 0; i < guide.rows.length; i++) {
          const r = guide.rows[i];
          if (relY < r.startY + r.height / 2) {
            target = i;
            break;
          }
        }
        if (target !== rowIndex) {
          moveTableRow(editor, guide.tablePos, rowIndex, target);
          selectTableRow(editor, guide.tablePos, target);
        }
        setDragRow(null);
      } else {
        handleSelectRow(rowIndex);
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  const handleHeaderButtonClick = () => {
    editor.commands.focus();
    selectAllTable(editor, guide.tablePos);
    setBorderOpen(false);
    setMenuOpen((prev) => !prev);
  };

  const handleAddParagraphBelow = () => {
    editor.commands.focus();
    const tableNode = editor.state.doc.nodeAt(guide.tablePos);
    if (!tableNode) return;
    const endPos = guide.tablePos + tableNode.nodeSize;
    const pNode = editor.schema.nodes.paragraph.create({ id: newBlockId() });
    editor.view.dispatch(editor.state.tr.insert(endPos, pNode));
    setMenuOpen(false);
  };

  return (
    <>
      <div
        ref={containerRef}
        // 层级低于编辑器气泡（.editor-bubble z-index 6）：表格操作气泡悬在
        // 表头上方，若导轨在上会拦截气泡按钮（合并/拆分等）的点击。导轨只
        // 压在块手柄（4）之上；左上角表格菜单按钮单独放在更高图层。
        className="table-insert-guide-container absolute pointer-events-none select-none z-[5]"
        style={{
          top: guide.tableRect.top,
          left: guide.tableRect.left,
          width: guide.tableRect.width,
          height: guide.tableRect.height,
        }}
      >
        {/* 顶部列导轨：20px 高的浅灰圆角底衬，紧贴表格上缘（参考设计：灰色
          圆角"托盘"包住表格的左上外缘，网格线直接与托盘相接）。分段仍承载
          列选择 / 拖动排序；左上角 20×20 的圆角连接块是纯装饰（不可交互）。 */}
        <div
          aria-hidden
          className={`absolute -top-3 -left-3 h-3 w-3 rounded-tl-[10px] pointer-events-none transition-colors ${
            selKind?.type === "all" || menuOpen
              ? "bg-[#e8f0fe]"
              : "bg-[#eff0f1]"
          }`}
        />
        <div
          className={`absolute -top-3 left-0 right-0 h-3 flex overflow-hidden rounded-tr-[10px] pointer-events-auto transition-colors ${
            selKind?.type === "all" || menuOpen
              ? "bg-[#e8f0fe]"
              : "bg-[#eff0f1]"
          }`}
          style={{ width: guide.tableRect.width }}
        >
          {guide.cols.map((col) => {
            const isSelected =
              selKind?.type === "col" && selKind.colIndex === col.index;
            const isBeingDragged = dragCol?.fromIndex === col.index;
            return (
              <div
                key={`top-col-${col.index}`}
                className={`relative h-full transition-colors cursor-pointer ${
                  isBeingDragged
                    ? "bg-blue-200/60 cursor-grabbing"
                    : "hover:bg-slate-200/70"
                }`}
                style={{ width: col.width }}
                title={
                  guide.canReorderColumns
                    ? `选中第 ${col.index + 1} 列（可拖动调整位置）`
                    : `选中第 ${col.index + 1} 列`
                }
                onPointerDown={(e) => handleColPointerDown(e, col.index)}
              >
                {/* 选中时的深蓝色指示条：覆盖整个状态条 */}
                {isSelected && <div className="absolute inset-0 bg-blue-600" />}
              </div>
            );
          })}
        </div>

        {/* 列拖拽时的实时插入指示线 */}
        {dragCol && guide.cols[dragCol.targetIndex] && (
          <div
            className="absolute -top-3 w-0.5 bg-blue-600 z-40 pointer-events-none shadow-md"
            style={{
              left:
                dragCol.targetIndex > dragCol.fromIndex
                  ? guide.cols[dragCol.targetIndex].endX
                  : guide.cols[dragCol.targetIndex].startX,
              height: guide.tableRect.height + 12,
            }}
          />
        )}

        {/* 左侧行导轨：与顶部同一块灰色圆角托盘的左缘 */}
        <div
          className={`absolute top-0 -left-3 w-3 flex flex-col overflow-hidden rounded-bl-[10px] pointer-events-auto transition-colors ${
            selKind?.type === "all" || menuOpen
              ? "bg-[#e8f0fe]"
              : "bg-[#eff0f1]"
          }`}
          style={{ height: guide.tableRect.height }}
        >
          {guide.rows.map((row) => {
            const isSelected =
              selKind?.type === "row" && selKind.rowIndex === row.index;
            const isBeingDragged = dragRow?.fromIndex === row.index;
            return (
              <div
                key={`left-row-${row.index}`}
                className={`relative w-full transition-colors cursor-pointer ${
                  isBeingDragged
                    ? "bg-blue-200/60 cursor-grabbing"
                    : "hover:bg-slate-200/70"
                }`}
                style={{ height: row.height }}
                title={`选中第 ${row.index + 1} 行（可拖动调整位置）`}
                onPointerDown={(e) => handleRowPointerDown(e, row.index)}
              >
                {/* 选中时的深蓝色指示条：覆盖整个状态条 */}
                {isSelected && <div className="absolute inset-0 bg-blue-600" />}
              </div>
            );
          })}
        </div>

        {/* 行拖拽时的实时插入指示线 */}
        {dragRow && guide.rows[dragRow.targetIndex] && (
          <div
            className="absolute -left-3 h-0.5 bg-blue-600 z-40 pointer-events-none shadow-md"
            style={{
              top:
                dragRow.targetIndex > dragRow.fromIndex
                  ? guide.rows[dragRow.targetIndex].endY
                  : guide.rows[dragRow.targetIndex].startY,
              width: guide.tableRect.width + 12,
            }}
          />
        )}

        {/* 列边界圆点与快速加列：表格左缘 + 每列右缘各一枚（参考设计的圆点
          排在灰色托盘外侧的空白带里）。左缘点在第 1 列前插入，其余在该列后。 */}
        {[
          { key: "col-boundary-first", x: 0, insertIndex: -1 },
          ...guide.cols.map((col) => ({
            key: `col-boundary-${col.index}`,
            x: col.endX,
            insertIndex: col.index,
          })),
        ].map((boundary) => {
          const isHovered = hoveredCol === boundary.insertIndex;
          return (
            <div
              key={boundary.key}
              className="absolute pointer-events-auto flex items-center justify-center cursor-pointer z-30"
              style={{
                left: boundary.x - 8,
                top: -28,
                width: 16,
                height: 16,
              }}
              onMouseEnter={() => setHoveredCol(boundary.insertIndex)}
              onMouseLeave={() => setHoveredCol(null)}
            >
              {/* 未 hover 时仅显示托盘外侧的小灰点 */}
              {!isHovered && (
                <div className="w-1 h-1 rounded-full bg-[#bbbfc3] pointer-events-none" />
              )}

              {/* hover 时出现插入加号按钮覆盖小圆点 */}
              {isHovered && (
                <>
                  <button
                    type="button"
                    className="w-4 h-4 bg-blue-600 hover:bg-blue-700 text-white rounded-full flex items-center justify-center shadow-md cursor-pointer transition-transform hover:scale-110 active:scale-95 text-xs font-bold leading-none z-40"
                    title="在此处插入列"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleInsertCol(boundary.insertIndex);
                    }}
                  >
                    <EditorIcon name="plus" size={10} />
                  </button>
                  {/* 贯穿表格的垂直参考对齐线 */}
                  <div
                    className="absolute top-[16px] left-1/2 -translate-x-1/2 w-0.5 bg-blue-500 z-20 pointer-events-none shadow-sm"
                    style={{ height: guide.tableRect.height + 12 }}
                  />
                </>
              )}
            </div>
          );
        })}

        {/* 行边界圆点与快速加行：表格上缘 + 每行下缘各一枚。上缘点在第 1 行
          前插入，其余在该行后插入。 */}
        {[
          { key: "row-boundary-first", y: 0, insertIndex: -1 },
          ...guide.rows.map((row) => ({
            key: `row-boundary-${row.index}`,
            y: row.endY,
            insertIndex: row.index,
          })),
        ].map((boundary) => {
          const isHovered = hoveredRow === boundary.insertIndex;
          return (
            <div
              key={boundary.key}
              className="absolute pointer-events-auto flex items-center justify-center cursor-pointer z-30"
              style={{
                left: -28,
                top: boundary.y - 8,
                width: 16,
                height: 16,
              }}
              onMouseEnter={() => setHoveredRow(boundary.insertIndex)}
              onMouseLeave={() => setHoveredRow(null)}
            >
              {/* 未 hover 时仅显示托盘外侧的小灰点 */}
              {!isHovered && (
                <div className="w-1 h-1 rounded-full bg-[#bbbfc3] pointer-events-none" />
              )}

              {/* hover 时出现插入加号按钮覆盖小圆点 */}
              {isHovered && (
                <>
                  <button
                    type="button"
                    className="w-4 h-4 bg-blue-600 hover:bg-blue-700 text-white rounded-full flex items-center justify-center shadow-md cursor-pointer transition-transform hover:scale-110 active:scale-95 text-xs font-bold leading-none z-40"
                    title="在此处插入行"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleInsertRow(boundary.insertIndex);
                    }}
                  >
                    <EditorIcon name="plus" size={10} />
                  </button>
                  {/* 贯穿表格的水平参考对齐线 */}
                  <div
                    className="absolute left-[16px] top-1/2 -translate-y-1/2 h-0.5 bg-blue-500 z-20 pointer-events-none shadow-sm"
                    style={{ width: guide.tableRect.width + 12 }}
                  />
                </>
              )}
            </div>
          );
        })}
      </div>
      <div
        ref={headerRef}
        className="absolute pointer-events-none select-none z-30"
        style={{ top: guide.tableRect.top, left: guide.tableRect.left }}
      >
        {/* 表格左上角操作手柄（参考设计的白色胶囊按钮，垂直对齐顶部圆点行） */}
        <div
          className="absolute -top-[34px] -left-[60px] w-14 h-7 pointer-events-auto flex items-center justify-center gap-1 bg-white border border-[#d8dbe7] rounded-full shadow-sm hover:shadow-md text-slate-500 hover:text-indigo-600 hover:border-indigo-300 cursor-pointer transition-all"
          title="表格选项 (全选表格并打开菜单)"
          onClick={handleHeaderButtonClick}
        >
          <EditorIcon name="table" size={14} className="text-emerald-600" />
          <EditorIcon
            name="grip-vertical"
            size={10}
            className="text-slate-400"
          />
        </div>

        {/* 图片 2: 点击左上角手柄弹出的上下文菜单 */}
        {menuOpen && (
          <div
            ref={menuRef}
            className="absolute top-0 -left-[60px] w-44 bg-white border border-slate-200 rounded-xl shadow-2xl p-1.5 z-50 text-xs text-slate-700 pointer-events-auto animate-in fade-in zoom-in-95 duration-100 flex flex-col"
          >
            {/* 剪切 */}
            <button
              type="button"
              className="px-2.5 py-1.5 rounded-md hover:bg-slate-100 flex items-center gap-2 text-left cursor-pointer transition-colors"
              onClick={() => {
                removeTable(editor);
                setMenuOpen(false);
              }}
            >
              <EditorIcon
                name="scissors"
                size={13}
                className="text-slate-500"
              />
              <span>剪切</span>
            </button>

            {/* 复制 */}
            <button
              type="button"
              className="px-2.5 py-1.5 rounded-md hover:bg-slate-100 flex items-center gap-2 text-left cursor-pointer transition-colors"
              onClick={() => {
                const tableNode = editor.state.doc.nodeAt(guide.tablePos);
                if (tableNode) {
                  void navigator.clipboard.writeText(tableNode.textContent);
                }
                setMenuOpen(false);
              }}
            >
              <EditorIcon name="copy" size={13} className="text-slate-500" />
              <span>复制</span>
            </button>

            {/* 删除 */}
            <button
              type="button"
              className="px-2.5 py-1.5 rounded-md hover:bg-red-50 text-red-600 flex items-center gap-2 text-left cursor-pointer transition-colors font-medium"
              onClick={() => {
                removeTable(editor);
                setMenuOpen(false);
              }}
            >
              <EditorIcon name="trash" size={13} />
              <span>删除表格</span>
            </button>

            <div className="h-px bg-slate-100 my-1" />

            {/* 复制链接 */}
            <button
              type="button"
              className="px-2.5 py-1.5 rounded-md hover:bg-slate-100 flex items-center gap-2 text-left cursor-pointer transition-colors"
              onClick={() => {
                if (guide.tableBlockId) {
                  if (onCopyBlockLink) {
                    onCopyBlockLink(guide.tableBlockId);
                  } else {
                    void navigator.clipboard?.writeText(
                      window.location.origin +
                        window.location.pathname +
                        "#" +
                        guide.tableBlockId,
                    );
                  }
                }
                setMenuOpen(false);
              }}
            >
              <EditorIcon name="link" size={13} className="text-slate-500" />
              <span>复制链接</span>
            </button>

            <div className="h-px bg-slate-100 my-1" />

            {/* 标题行 Switch */}
            <div
              className="px-2.5 py-1.5 rounded-md hover:bg-slate-100 flex items-center justify-between cursor-pointer transition-colors"
              onClick={() => toggleTableHeaderRow(editor)}
            >
              <div className="flex items-center gap-2">
                <EditorIcon
                  name="table-header-row"
                  size={13}
                  className="text-slate-500"
                />
                <span>标题行</span>
              </div>
              <div
                className={`w-7 h-4 rounded-full transition-colors relative flex items-center p-0.5 ${
                  metrics?.headerRow ? "bg-blue-600" : "bg-slate-300"
                }`}
              >
                <div
                  className={`w-3 h-3 bg-white rounded-full transition-transform shadow-xs ${
                    metrics?.headerRow ? "translate-x-3" : "translate-x-0"
                  }`}
                />
              </div>
            </div>

            {/* 标题列 Switch */}
            <div
              className="px-2.5 py-1.5 rounded-md hover:bg-slate-100 flex items-center justify-between cursor-pointer transition-colors"
              onClick={() => toggleTableHeaderColumn(editor)}
            >
              <div className="flex items-center gap-2">
                <EditorIcon
                  name="table-header-column"
                  size={13}
                  className="text-slate-500"
                />
                <span>标题列</span>
              </div>
              <div
                className={`w-7 h-4 rounded-full transition-colors relative flex items-center p-0.5 ${
                  metrics?.headerCol ? "bg-blue-600" : "bg-slate-300"
                }`}
              >
                <div
                  className={`w-3 h-3 bg-white rounded-full transition-transform shadow-xs ${
                    metrics?.headerCol ? "translate-x-3" : "translate-x-0"
                  }`}
                />
              </div>
            </div>

            {/* 均分列宽 */}
            <button
              type="button"
              className="px-2.5 py-1.5 rounded-md hover:bg-slate-100 flex items-center gap-2 text-left cursor-pointer transition-colors"
              onClick={() => {
                distributeTableColumnsEvenly(editor, guide.tablePos);
                setMenuOpen(false);
              }}
            >
              <EditorIcon
                name="columns-even"
                size={13}
                className="text-slate-500"
              />
              <span>均分列宽</span>
            </button>

            {/* 表格外框（P2-T033）：样式/粗细/颜色/透明度 */}
            <div className="relative">
              <button
                type="button"
                className={`w-full px-2.5 py-1.5 rounded-md hover:bg-slate-100 flex items-center justify-between text-left cursor-pointer transition-colors ${
                  borderOpen ? "bg-indigo-50 text-indigo-700" : ""
                }`}
                aria-expanded={borderOpen}
                onClick={() => setBorderOpen((prev) => !prev)}
              >
                <span className="flex items-center gap-2">
                  <EditorIcon
                    name="border"
                    size={13}
                    className="text-slate-500"
                  />
                  <span>表格边框</span>
                </span>
                <EditorIcon
                  name="chevron-right"
                  size={12}
                  className="text-slate-400"
                />
              </button>
              {borderOpen && (
                <div className="absolute left-full top-0 ml-2 z-50">
                  <BorderPanelContent
                    value={currentTableBorder(editor.state)}
                    onChange={(next) => setTableBorder(next)(editor)}
                    onReset={() => setTableBorder(UNSET_BORDER)(editor)}
                    label="表格边框"
                  />
                </div>
              )}
            </div>

            <div className="h-px bg-slate-100 my-1" />

            {/* 在下方添加 */}
            <button
              type="button"
              className="px-2.5 py-1.5 rounded-md hover:bg-slate-100 flex items-center gap-2 text-left cursor-pointer transition-colors"
              onClick={handleAddParagraphBelow}
            >
              <EditorIcon name="plus" size={13} className="text-slate-500" />
              <span>在下方添加</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}
