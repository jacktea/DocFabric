import { useEffect, useState, useRef } from "react";
import type { Editor } from "@tiptap/core";
import {
  EDITOR_VISIBILITY_SYNC_EVENT,
  insertTableColumnAtIndex,
  insertTableRowAtIndex,
  isDomNodeVisibleInEditor,
  selectTableRow,
  selectTableColumn,
  tableSelectionKind,
  moveTableRow,
  moveTableColumn,
} from "../../core/index.ts";
import { Button } from "./EditorPrimitives.tsx";
import { EditorIcon } from "./EditorIcon.tsx";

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
  fullTableWidth: number;
  scrollOffsetX: number;
  cols: ColGuide[];
  rows: RowGuide[];
  /** 含合并单元格时禁用列拖拽排序（按列号搬移会破坏 colspan/rowspan 结构）。 */
  canReorderColumns: boolean;
}

export function TableInsertGuide({
  editor,
  editorElement,
}: TableInsertGuideProps) {
  const [guide, setGuide] = useState<GuideState | null>(null);
  const [hoveredCol, setHoveredCol] = useState<number | null>(null);
  const [hoveredRow, setHoveredRow] = useState<number | null>(null);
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

  useEffect(() => {
    if (!editorElement) return;

    const findActiveTable = (): HTMLTableElement | null => {
      if (
        hoveredTableRef.current &&
        isDomNodeVisibleInEditor(hoveredTableRef.current, editorElement)
      ) {
        return hoveredTableRef.current;
      }
      hoveredTableRef.current = null;
      const hoveredTables = editorElement.querySelectorAll<HTMLTableElement>(
        ".tiptap table:hover",
      );
      for (const hovered of hoveredTables) {
        if (isDomNodeVisibleInEditor(hovered, editorElement)) return hovered;
      }

      if (editor.isActive("table")) {
        const sel = window.getSelection();
        if (sel && sel.anchorNode) {
          const node =
            sel.anchorNode instanceof HTMLElement
              ? sel.anchorNode
              : sel.anchorNode.parentElement;
          const tbl = node?.closest(".tiptap table");
          if (
            tbl instanceof HTMLTableElement &&
            isDomNodeVisibleInEditor(tbl, editorElement)
          ) {
            return tbl;
          }
        }
        // P2-T033：点击表格左上角菜单/内联边框面板会抢走 DOM selection，
        // 但编辑器 state 的 CellSelection 仍在表格内。按 state 祖先回退，
        // 避免改一次外框后整个导轨/菜单因指南找不到表格而卸载。
        try {
          const { $from } = editor.state.selection;
          for (let depth = $from.depth; depth >= 0; depth--) {
            if ($from.node(depth).type.name === "table") {
              const dom = editor.view.nodeDOM($from.before(depth));
              if (
                dom instanceof HTMLTableElement &&
                isDomNodeVisibleInEditor(dom, editorElement)
              ) {
                return dom;
              }
              if (dom instanceof HTMLElement) {
                const nested = dom.querySelector("table");
                if (
                  nested instanceof HTMLTableElement &&
                  isDomNodeVisibleInEditor(nested, editorElement)
                ) {
                  return nested;
                }
              }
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
      if (!tableDOM || !isDomNodeVisibleInEditor(tableDOM, editorElement)) {
        hoveredTableRef.current = null;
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

      const visibleTableRect = (tbl: HTMLTableElement) => {
        const tableRect = tbl.getBoundingClientRect();
        const scrollWrapper = tbl.closest(".kdoc-table-scroll, .tableWrapper");
        const scrollRect = scrollWrapper?.getBoundingClientRect();
        const visibleLeft = scrollRect
          ? Math.max(tableRect.left, scrollRect.left)
          : tableRect.left;
        const visibleRight = scrollRect
          ? Math.min(tableRect.right, scrollRect.right)
          : tableRect.right;
        return {
          tableRect,
          visibleLeft,
          visibleRight,
          visibleWidth: Math.max(0, visibleRight - visibleLeft),
          scrollOffsetX: Math.max(0, visibleLeft - tableRect.left),
        };
      };

      const pageRect = editorElement.getBoundingClientRect();
      const { tableRect, visibleLeft, visibleWidth, scrollOffsetX } =
        visibleTableRect(tableDOM);

      const relTop = tableRect.top - pageRect.top;
      const relLeft = visibleLeft - pageRect.left;

      const rows = Array.from(tableDOM.rows);
      if (rows.length === 0) {
        setGuide(null);
        return;
      }

      const firstRow = rows[0];
      const cells = Array.from(firstRow.cells);

      // 按 colspan 展开：首行的合并单元格占多个 map 列，导轨必须与 TableMap
      // 的列号一一对应，否则点第 N 段会选中/插入到错误的列。使用实测
      // DOMRect 对齐网格线，避免 offsetWidth 整数取整累积误差。
      const colGuides: ColGuide[] = [];
      cells.forEach((cell, cellIdx) => {
        const span = Math.max(1, cell.colSpan || 1);
        const cellRect = cell.getBoundingClientRect();
        const cellStart = cellIdx === 0 ? 0 : cellRect.left - tableRect.left;
        const cellEnd =
          cellIdx === cells.length - 1
            ? tableRect.width
            : cellRect.right - tableRect.left;
        const per = (cellEnd - cellStart) / span;
        for (let s = 0; s < span; s++) {
          const startX = cellStart + per * s;
          colGuides.push({
            index: colGuides.length,
            startX,
            width: per,
            endX: startX + per,
          });
        }
      });

      const rowGuides: RowGuide[] = [];
      rows.forEach((row, idx) => {
        const rowRect = row.getBoundingClientRect();
        const startY = idx === 0 ? 0 : rowRect.top - tableRect.top;
        const endY =
          idx === rows.length - 1
            ? tableRect.height
            : rowRect.bottom - tableRect.top;
        rowGuides.push({
          index: idx,
          startY,
          height: Math.max(0, endY - startY),
          endY,
        });
      });

      setGuide({
        tablePos,
        tableBlockId,
        tableRect: {
          top: relTop,
          left: relLeft,
          width: visibleWidth,
          height: tableRect.height,
        },
        fullTableWidth: tableRect.width,
        scrollOffsetX,
        cols: colGuides,
        rows: rowGuides,
        canReorderColumns: !hasMergedCells,
      });
    };

    /**
     * 表格外缘容差：浮层控件分布在表格左/上外侧（顶部圆点行与行列选择
     * 托盘），指针穿过这些区域时保持导轨可见；更左侧的块级操作由统一块
     * 手柄承担。
     */
    const GUIDE_ZONE = { top: 40, left: 28, right: 8, bottom: 8 };
    const tableNearPoint = (x: number, y: number): HTMLTableElement | null => {
      let best: HTMLTableElement | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      editorElement
        .querySelectorAll<HTMLTableElement>(".tiptap table")
        .forEach((tbl) => {
          if (!isDomNodeVisibleInEditor(tbl, editorElement)) return;
          const tableRect = tbl.getBoundingClientRect();
          const scrollWrapper = tbl.closest(
            ".kdoc-table-scroll, .tableWrapper",
          );
          const scrollRect = scrollWrapper?.getBoundingClientRect();
          const left = scrollRect
            ? Math.max(tableRect.left, scrollRect.left)
            : tableRect.left;
          const right = scrollRect
            ? Math.min(tableRect.right, scrollRect.right)
            : tableRect.right;
          const top = tableRect.top;
          const bottom = tableRect.bottom;
          const dx = x < left ? left - x : x > right ? x - right : 0;
          const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
          const withinZone =
            (x < left ? dx <= GUIDE_ZONE.left : dx <= GUIDE_ZONE.right) &&
            (y < top ? dy <= GUIDE_ZONE.top : dy <= GUIDE_ZONE.bottom);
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
        containerRef.current &&
        e.target instanceof Node &&
        containerRef.current.contains(e.target)
      )
        return;
      const target = e.target as HTMLElement | null;
      const directTable = target?.closest(
        ".tiptap table",
      ) as HTMLTableElement | null;
      const tbl =
        directTable && isDomNodeVisibleInEditor(directTable, editorElement)
          ? directTable
          : tableNearPoint(e.clientX, e.clientY);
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

    const handleVisibilitySync = () => {
      if (
        hoveredTableRef.current &&
        !isDomNodeVisibleInEditor(hoveredTableRef.current, editorElement)
      ) {
        hoveredTableRef.current = null;
      }
      updateGuides();
    };

    editorElement.addEventListener("mousemove", handleMouseMove);
    editorElement.addEventListener("mouseleave", handleMouseLeave);
    editorElement.addEventListener("scroll", updateGuides, true);
    editorElement.addEventListener(
      EDITOR_VISIBILITY_SYNC_EVENT,
      handleVisibilitySync,
    );
    editorElement.addEventListener("toggle", handleVisibilitySync, true);
    editor.on("selectionUpdate", updateGuides);
    editor.on("transaction", updateGuides);
    window.addEventListener("resize", updateGuides);
    // 经典模式独立宿主中页面级滚动不会触发 editorElement 的 scroll；
    // 捕获阶段监听 window，保证导轨坐标随页面滚动同步，避免整体上移错位。
    window.addEventListener("scroll", updateGuides, true);
    window.addEventListener("table-column-resizing", updateGuides);

    return () => {
      editorElement.removeEventListener("mousemove", handleMouseMove);
      editorElement.removeEventListener("mouseleave", handleMouseLeave);
      editorElement.removeEventListener("scroll", updateGuides, true);
      editorElement.removeEventListener(
        EDITOR_VISIBILITY_SYNC_EVENT,
        handleVisibilitySync,
      );
      editorElement.removeEventListener("toggle", handleVisibilitySync, true);
      editor.off("selectionUpdate", updateGuides);
      editor.off("transaction", updateGuides);
      window.removeEventListener("resize", updateGuides);
      window.removeEventListener("scroll", updateGuides, true);
      window.removeEventListener("table-column-resizing", updateGuides);
    };
  }, [editor, editorElement]);

  if (!guide) return null;

  const selKind = tableSelectionKind(editor.state);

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
        const relX =
          me.clientX - pageLeft - guide.tableRect.left + guide.scrollOffsetX;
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
        const relX =
          ue.clientX - pageLeft - guide.tableRect.left + guide.scrollOffsetX;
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

  return (
    <div
      ref={containerRef}
      // 层级低于编辑器气泡（.editor-bubble z-index 8）：表格操作气泡悬在
      // 表头上方，若导轨在上会拦截气泡按钮（合并/拆分等）的点击。
      className="table-insert-guide-container absolute pointer-events-none select-none z-[5]"
      style={{
        top: guide.tableRect.top,
        left: guide.tableRect.left,
        width: guide.tableRect.width,
        height: guide.tableRect.height,
      }}
    >
      {/* 顶部列导轨：浅灰圆角底衬紧贴表格上缘，承载列选择 / 拖动排序。 */}
      <div
        aria-hidden
        className={`absolute -top-2 -left-2 h-2 w-2 rounded-tl-[8px] pointer-events-none transition-colors ${
          selKind?.type === "all" ? "bg-[#e8f0fe]" : "bg-[#eff0f1]"
        }`}
      />
      <div
        className={`absolute -top-2 left-0 right-0 h-2 overflow-hidden rounded-tr-[8px] pointer-events-auto transition-colors ${
          selKind?.type === "all" ? "bg-[#e8f0fe]" : "bg-[#eff0f1]"
        }`}
        style={{ width: guide.tableRect.width }}
      >
        <div
          className="flex h-full"
          style={{
            width: guide.fullTableWidth,
            transform: guide.scrollOffsetX
              ? `translateX(-${guide.scrollOffsetX}px)`
              : undefined,
          }}
        >
          {guide.cols.map((col) => {
            const isSelected =
              selKind?.type === "col" && selKind.colIndex === col.index;
            const isBeingDragged = dragCol?.fromIndex === col.index;
            return (
              <div
                key={`top-col-${col.index}`}
                className={`relative h-full shrink-0 transition-colors cursor-pointer ${
                  isBeingDragged
                    ? "bg-primary/25 cursor-grabbing"
                    : "hover:bg-muted"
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
                {isSelected && <div className="absolute inset-0 bg-primary" />}
              </div>
            );
          })}
        </div>
      </div>

      {/* 列拖拽时的实时插入指示线 */}
      {dragCol &&
        guide.cols[dragCol.targetIndex] &&
        (() => {
          const left =
            (dragCol.targetIndex > dragCol.fromIndex
              ? guide.cols[dragCol.targetIndex].endX
              : guide.cols[dragCol.targetIndex].startX) - guide.scrollOffsetX;
          if (left < -1 || left > guide.tableRect.width + 1) return null;
          return (
            <div
              className="absolute -top-2 w-0.5 bg-primary z-40 pointer-events-none shadow-md"
              style={{
                left,
                height: guide.tableRect.height + 8,
              }}
            />
          );
        })()}

      {/* 左侧行导轨：与顶部同一块灰色圆角托盘的左缘 */}
      <div
        className={`absolute top-0 -left-2 w-2 flex flex-col overflow-hidden rounded-bl-[8px] pointer-events-auto transition-colors ${
          selKind?.type === "all" ? "bg-[#e8f0fe]" : "bg-[#eff0f1]"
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
              className={`relative w-full shrink-0 transition-colors cursor-pointer ${
                isBeingDragged
                  ? "bg-primary/25 cursor-grabbing"
                  : "hover:bg-muted"
              }`}
              style={{ height: row.height }}
              title={`选中第 ${row.index + 1} 行（可拖动调整位置）`}
              onPointerDown={(e) => handleRowPointerDown(e, row.index)}
            >
              {/* 选中时的深蓝色指示条：覆盖整个状态条 */}
              {isSelected && <div className="absolute inset-0 bg-primary" />}
            </div>
          );
        })}
      </div>

      {/* 行拖拽时的实时插入指示线 */}
      {dragRow && guide.rows[dragRow.targetIndex] && (
        <div
          className="absolute -left-2 h-0.5 bg-primary z-40 pointer-events-none shadow-md"
          style={{
            top:
              dragRow.targetIndex > dragRow.fromIndex
                ? guide.rows[dragRow.targetIndex].endY
                : guide.rows[dragRow.targetIndex].startY,
            width: guide.tableRect.width + 8,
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
        const localX = boundary.x - guide.scrollOffsetX;
        if (localX < -0.5 || localX > guide.tableRect.width + 0.5) return null;
        const isHovered = hoveredCol === boundary.insertIndex;
        return (
          <div
            key={boundary.key}
            className="absolute pointer-events-auto flex items-center justify-center cursor-pointer z-30"
            style={{
              left: localX - 8,
              top: -24,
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
                <Button
                  type="button"
                  variant="default"
                  size="icon-xs"
                  className="w-4 h-4 bg-primary hover:bg-primary/90 text-primary-foreground rounded-full flex items-center justify-center shadow-md cursor-pointer transition-transform hover:scale-110 active:scale-95 text-xs font-bold leading-none z-40"
                  title="在此处插入列"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleInsertCol(boundary.insertIndex);
                  }}
                >
                  <EditorIcon name="plus" size={10} />
                </Button>
                {/* 贯穿表格的垂直参考对齐线 */}
                <div
                  className="absolute top-[16px] left-1/2 -translate-x-1/2 w-0.5 bg-primary/90 z-20 pointer-events-none shadow-sm"
                  style={{ height: guide.tableRect.height + 8 }}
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
              left: -24,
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
                <Button
                  type="button"
                  variant="default"
                  size="icon-xs"
                  className="w-4 h-4 bg-primary hover:bg-primary/90 text-primary-foreground rounded-full flex items-center justify-center shadow-md cursor-pointer transition-transform hover:scale-110 active:scale-95 text-xs font-bold leading-none z-40"
                  title="在此处插入行"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleInsertRow(boundary.insertIndex);
                  }}
                >
                  <EditorIcon name="plus" size={10} />
                </Button>
                {/* 贯穿表格的水平参考对齐线 */}
                <div
                  className="absolute left-[16px] top-1/2 -translate-y-1/2 h-0.5 bg-primary/90 z-20 pointer-events-none shadow-sm"
                  style={{ width: guide.tableRect.width + 8 }}
                />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
