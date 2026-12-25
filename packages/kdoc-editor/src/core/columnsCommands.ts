import { closeHistory } from "@tiptap/pm/history";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { deleteBlockTransaction } from "./blockMenu.ts";
import {
  canDeleteBlockAt,
  canEditBlockAt,
  canInsertChildAt,
} from "./blockPermission.ts";
import { newBlockId } from "./extensions.ts";

export const MIN_COLUMNS = 2;
export const MAX_COLUMNS = 6;
export const MIN_COLUMN_WIDTH = 10;
export const MAX_COLUMN_WIDTH = 90;
export const DEFAULT_COLUMNS_GAP = 16;
export const MAX_COLUMNS_GAP = 64;

export interface ColumnsContext {
  columnsPos: number;
  columnsNode: ProseMirrorNode;
  columnPos: number;
  columnNode: ProseMirrorNode;
  columnIndex: number;
  columnCount: number;
  gap: number | null;
  widths: (number | null)[];
}

export function normalizeColumnGap(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(0, Math.min(MAX_COLUMNS_GAP, Math.round(raw)));
  }
  return DEFAULT_COLUMNS_GAP;
}

export function readColumnsWidths(node: ProseMirrorNode): (number | null)[] {
  const widths: (number | null)[] = [];
  for (let i = 0; i < node.childCount; i += 1) {
    const raw = node.child(i).attrs?.width;
    if (
      typeof raw === "number" &&
      Number.isFinite(raw) &&
      raw >= MIN_COLUMN_WIDTH &&
      raw <= MAX_COLUMN_WIDTH
    ) {
      widths.push(Math.round(raw));
    } else {
      widths.push(null);
    }
  }
  return widths;
}

/**
 * 将任意 `(number | null)[]` 规整为整型百分比数组（单项满足 10..90，总和 100）。
 * 未指定列宽的列按等分占比填充。
 */
export function resolvedColumnPercentages(
  widths: readonly (number | null)[],
): number[] {
  const count = widths.length;
  if (count === 0) return [];
  if (count === 1) return [100];

  const allNull = widths.every((w) => w === null);
  if (allNull) {
    const base = Math.floor(100 / count);
    let remainder = 100 - base * count;
    return widths.map(() => {
      if (remainder > 0) {
        remainder -= 1;
        return base + 1;
      }
      return base;
    });
  }

  const explicitSum = widths.reduce<number>(
    (acc, w) => acc + (typeof w === "number" ? w : 0),
    0,
  );
  const nullCount = widths.filter((w) => w === null).length;
  const fallbackWeight =
    nullCount > 0
      ? explicitSum < 100
        ? Math.max(MIN_COLUMN_WIDTH, (100 - explicitSum) / nullCount)
        : Math.max(
            MIN_COLUMN_WIDTH,
            explicitSum / Math.max(1, count - nullCount),
          )
      : MIN_COLUMN_WIDTH;

  const rawWeights = widths.map((w) =>
    typeof w === "number" ? Math.max(MIN_COLUMN_WIDTH, w) : fallbackWeight,
  );
  const totalWeight = rawWeights.reduce((acc, w) => acc + w, 0) || 1;
  const scaled = rawWeights.map((w) => (w / totalWeight) * 100);
  const out = scaled.map((value) =>
    Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, Math.floor(value))),
  );

  // 最大余数法微调至和为 100，并保持每一项不越出 10..90 边界
  let diff = 100 - out.reduce((acc, w) => acc + w, 0);
  const order = scaled
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac);

  while (diff > 0) {
    let progressed = false;
    for (const item of order) {
      if (diff <= 0) break;
      if (out[item.index] < MAX_COLUMN_WIDTH) {
        out[item.index] += 1;
        diff -= 1;
        progressed = true;
      }
    }
    if (!progressed) break;
  }

  while (diff < 0) {
    let progressed = false;
    for (let i = order.length - 1; i >= 0; i -= 1) {
      if (diff >= 0) break;
      const idx = order[i].index;
      if (out[idx] > MIN_COLUMN_WIDTH) {
        out[idx] -= 1;
        diff += 1;
        progressed = true;
      }
    }
    if (!progressed) break;
  }

  return out;
}

/**
 * 拖动第 `dividerIndex` 条列分隔线时调整相邻两列宽度占比（保持总和不变且每列 10..90）。
 */
export function computePairDragWidths(
  baseWidths: readonly number[],
  dividerIndex: number,
  deltaPercent: number,
): number[] {
  const next = [...baseWidths];
  if (
    dividerIndex < 0 ||
    dividerIndex >= next.length - 1 ||
    !Number.isFinite(deltaPercent)
  ) {
    return next;
  }
  const left = next[dividerIndex];
  const right = next[dividerIndex + 1];
  const pairSum = left + right;
  const minLeft = Math.max(MIN_COLUMN_WIDTH, pairSum - MAX_COLUMN_WIDTH);
  const maxLeft = Math.min(MAX_COLUMN_WIDTH, pairSum - MIN_COLUMN_WIDTH);
  const desiredLeft = Math.round(left + deltaPercent);
  const clampedLeft = Math.max(minLeft, Math.min(maxLeft, desiredLeft));
  next[dividerIndex] = clampedLeft;
  next[dividerIndex + 1] = pairSum - clampedLeft;
  return next;
}

/** 查询当前选区所在的分栏容器上下文；未落在分栏内时返回 `null`。 */
export function findColumnsContext(state: EditorState): ColumnsContext | null {
  const { selection, doc } = state;
  if (
    selection instanceof NodeSelection &&
    selection.node.type.name === "columns" &&
    selection.node.childCount > 0
  ) {
    const columnsNode = selection.node;
    const columnNode = columnsNode.child(0);
    return {
      columnsPos: selection.from,
      columnsNode,
      columnPos: selection.from + 1,
      columnNode,
      columnIndex: 0,
      columnCount: columnsNode.childCount,
      gap:
        typeof columnsNode.attrs?.gap === "number"
          ? Math.round(columnsNode.attrs.gap)
          : null,
      widths: readColumnsWidths(columnsNode),
    };
  }

  if (
    selection instanceof NodeSelection &&
    selection.node.type.name === "column"
  ) {
    const $col = doc.resolve(selection.from);
    if ($col.depth >= 1 && $col.parent.type.name === "columns") {
      const columnsNode = $col.parent;
      const columnIndex = $col.index($col.depth);
      return {
        columnsPos: $col.before($col.depth),
        columnsNode,
        columnPos: selection.from,
        columnNode: selection.node,
        columnIndex,
        columnCount: columnsNode.childCount,
        gap:
          typeof columnsNode.attrs?.gap === "number"
            ? Math.round(columnsNode.attrs.gap)
            : null,
        widths: readColumnsWidths(columnsNode),
      };
    }
  }

  const $from = selection.$from;
  let columnsDepth = -1;
  let columnDepth = -1;
  for (let d = $from.depth; d >= 1; d -= 1) {
    const name = $from.node(d).type.name;
    if (name === "column" && columnDepth === -1) {
      columnDepth = d;
    } else if (name === "columns") {
      columnsDepth = d;
      break;
    }
  }
  if (columnsDepth === -1) return null;

  const columnsNode = $from.node(columnsDepth);
  if (columnsNode.childCount === 0) return null;

  const columnsPos = $from.before(columnsDepth);
  let columnIndex = 0;
  let columnPos = columnsPos + 1;
  let columnNode = columnsNode.child(0);
  if (columnDepth > columnsDepth) {
    columnIndex = $from.index(columnsDepth);
    columnPos = $from.before(columnDepth);
    columnNode = $from.node(columnDepth);
  }

  return {
    columnsPos,
    columnsNode,
    columnPos,
    columnNode,
    columnIndex,
    columnCount: columnsNode.childCount,
    gap:
      typeof columnsNode.attrs?.gap === "number"
        ? Math.round(columnsNode.attrs.gap)
        : null,
    widths: readColumnsWidths(columnsNode),
  };
}

export function isInColumnsContext(state: EditorState): boolean {
  return findColumnsContext(state) !== null;
}

export function columnsMetrics(state: EditorState): ColumnsContext | null {
  return findColumnsContext(state);
}

function columnChildPositions(
  columnsPos: number,
  columnsNode: ProseMirrorNode,
): number[] {
  const positions: number[] = [];
  let offset = columnsPos + 1;
  for (let i = 0; i < columnsNode.childCount; i += 1) {
    positions.push(offset);
    offset += columnsNode.child(i).nodeSize;
  }
  return positions;
}

function resetChildWidthsEqual(
  tr: Transaction,
  columnsPos: number,
  columnsNode: ProseMirrorNode,
) {
  const positions = columnChildPositions(columnsPos, columnsNode);
  for (let i = 0; i < columnsNode.childCount; i += 1) {
    const col = columnsNode.child(i);
    if (col.attrs?.width !== null && col.attrs?.width !== undefined) {
      tr.setNodeMarkup(positions[i], undefined, {
        ...col.attrs,
        width: null,
      });
    }
  }
}

function insertColumnRelative(
  view: EditorView,
  side: "before" | "after",
  idGen: () => string = newBlockId,
): boolean {
  const ctx = findColumnsContext(view.state);
  if (!ctx || ctx.columnCount >= MAX_COLUMNS) return false;
  if (
    !canEditBlockAt(view.state, ctx.columnsPos) ||
    !canInsertChildAt(view.state, ctx.columnsPos)
  ) {
    return false;
  }
  const columnType = view.state.schema.nodes.column;
  const paragraphType = view.state.schema.nodes.paragraph;
  if (!columnType || !paragraphType) return false;

  const insertIndex = side === "before" ? ctx.columnIndex : ctx.columnIndex + 1;
  const newParagraph = paragraphType.create({ id: idGen() });
  const newColumn = columnType.create({ id: idGen(), width: null }, [
    newParagraph,
  ]);

  const tr = view.state.tr;
  const hasExplicitWidths = ctx.widths.some((w) => w !== null);
  if (hasExplicitWidths) {
    resetChildWidthsEqual(tr, ctx.columnsPos, ctx.columnsNode);
  }

  let insertOffset = ctx.columnsPos + 1;
  for (let i = 0; i < insertIndex; i += 1) {
    insertOffset += tr.doc.nodeAt(ctx.columnsPos)!.child(i).nodeSize;
  }

  tr.insert(insertOffset, newColumn);
  const caretPos = Math.min(insertOffset + 2, tr.doc.content.size);
  tr.setSelection(TextSelection.near(tr.doc.resolve(caretPos), 1));
  view.dispatch(closeHistory(tr.scrollIntoView()));
  return true;
}

/** 在当前栏左侧插入新栏（最多 6 栏；若存在非等宽占比则重算为等宽）。 */
export function insertColumnBefore(
  view: EditorView,
  idGen: () => string = newBlockId,
): boolean {
  return insertColumnRelative(view, "before", idGen);
}

/** 在当前栏右侧插入新栏（最多 6 栏；若存在非等宽占比则重算为等宽）。 */
export function insertColumnAfter(
  view: EditorView,
  idGen: () => string = newBlockId,
): boolean {
  return insertColumnRelative(view, "after", idGen);
}

/**
 * 删除当前栏：
 * - 若当前共有 2 栏：删除当前栏并**将剩余唯一栏的子块自动解包提升到外层**（单步可 Undo）。
 * - 若当前 > 2 栏：删除当前栏；若其余栏存在显式 width，则等比归一化为 10..90 整数百分比。
 */
export function deleteCurrentColumn(view: EditorView): boolean {
  const ctx = findColumnsContext(view.state);
  if (!ctx) return false;
  if (
    !canEditBlockAt(view.state, ctx.columnsPos) ||
    !canDeleteBlockAt(view.state, ctx.columnPos)
  ) {
    return false;
  }

  const { columnsPos, columnsNode, columnIndex, columnCount } = ctx;
  const tr = view.state.tr;

  if (columnCount <= MIN_COLUMNS) {
    const remainingIndex = columnIndex === 0 ? 1 : 0;
    const remainingColumn = columnsNode.child(remainingIndex);
    const replacement = remainingColumn.content;
    tr.replaceWith(columnsPos, columnsPos + columnsNode.nodeSize, replacement);
    const targetPos = Math.min(columnsPos + 1, tr.doc.content.size);
    tr.setSelection(TextSelection.near(tr.doc.resolve(targetPos), 1));
    view.dispatch(closeHistory(tr.scrollIntoView()));
    return true;
  }

  const positions = columnChildPositions(columnsPos, columnsNode);
  const deleteStart = positions[columnIndex];
  const deleteEnd = deleteStart + ctx.columnNode.nodeSize;
  tr.delete(deleteStart, deleteEnd);

  const nextWidths = ctx.widths.filter((_, index) => index !== columnIndex);
  const nextHasExplicit = nextWidths.some((w) => w !== null);
  const updatedColumns = tr.doc.nodeAt(columnsPos);
  if (updatedColumns && nextHasExplicit) {
    const normalized = resolvedColumnPercentages(nextWidths);
    const nextPositions = columnChildPositions(columnsPos, updatedColumns);
    for (let i = 0; i < updatedColumns.childCount; i += 1) {
      const col = updatedColumns.child(i);
      if ((col.attrs?.width ?? null) !== normalized[i]) {
        tr.setNodeMarkup(nextPositions[i], undefined, {
          ...col.attrs,
          width: normalized[i],
        });
      }
    }
  }

  const nextUpdated = tr.doc.nodeAt(columnsPos);
  if (nextUpdated && nextUpdated.childCount > 0) {
    const nextIdx = Math.min(columnIndex, nextUpdated.childCount - 1);
    const nextPosList = columnChildPositions(columnsPos, nextUpdated);
    const caretPos = Math.min(nextPosList[nextIdx] + 1, tr.doc.content.size);
    tr.setSelection(TextSelection.near(tr.doc.resolve(caretPos), 1));
  }

  view.dispatch(closeHistory(tr.scrollIntoView()));
  return true;
}

/** 批量设置所有栏的显式宽度权重（10..90 整数或 `null` 表示等宽）。 */
export function setColumnsWidths(
  view: EditorView,
  widths: readonly (number | null)[],
): boolean {
  const ctx = findColumnsContext(view.state);
  if (!ctx || widths.length !== ctx.columnCount) return false;
  if (!canEditBlockAt(view.state, ctx.columnsPos)) return false;

  for (const w of widths) {
    if (
      w !== null &&
      (!Number.isInteger(w) || w < MIN_COLUMN_WIDTH || w > MAX_COLUMN_WIDTH)
    ) {
      return false;
    }
  }

  const tr = view.state.tr;
  const positions = columnChildPositions(ctx.columnsPos, ctx.columnsNode);
  for (let i = 0; i < ctx.columnCount; i += 1) {
    const col = ctx.columnsNode.child(i);
    const currentWidth =
      typeof col.attrs?.width === "number" ? col.attrs.width : null;
    if (currentWidth !== widths[i]) {
      tr.setNodeMarkup(positions[i], undefined, {
        ...col.attrs,
        width: widths[i],
      });
    }
  }

  if (!tr.docChanged) return false;
  view.dispatch(tr);
  return true;
}

/** 清除全部分栏显式宽度，恢复均分等宽。 */
export function resetColumnsEqualWidth(view: EditorView): boolean {
  const ctx = findColumnsContext(view.state);
  if (!ctx) return false;
  return setColumnsWidths(view, Array<null>(ctx.columnCount).fill(null));
}

/** 更新分栏间距（0..64 px，传 `null` 恢复默认）。 */
export function setColumnsGap(view: EditorView, gap: number | null): boolean {
  const ctx = findColumnsContext(view.state);
  if (!ctx) return false;
  if (!canEditBlockAt(view.state, ctx.columnsPos)) return false;
  if (
    gap !== null &&
    (!Number.isInteger(gap) || gap < 0 || gap > MAX_COLUMNS_GAP)
  ) {
    return false;
  }
  const currentGap =
    typeof ctx.columnsNode.attrs?.gap === "number"
      ? ctx.columnsNode.attrs.gap
      : null;
  if (currentGap === gap) return false;
  const tr = view.state.tr.setNodeMarkup(ctx.columnsPos, undefined, {
    ...ctx.columnsNode.attrs,
    gap,
  });
  view.dispatch(tr);
  return true;
}

/** 将整个分栏容器拆解展平为依次排列的普通子块。 */
export function unwrapColumnsBlock(view: EditorView): boolean {
  const ctx = findColumnsContext(view.state);
  if (!ctx) return false;
  if (!canEditBlockAt(view.state, ctx.columnsPos)) return false;
  const extracted: ProseMirrorNode[] = [];
  ctx.columnsNode.forEach((col) => {
    col.forEach((child) => {
      extracted.push(child);
    });
  });
  if (extracted.length === 0) return false;
  const tr = view.state.tr.replaceWith(
    ctx.columnsPos,
    ctx.columnsPos + ctx.columnsNode.nodeSize,
    Fragment.fromArray(extracted),
  );
  const caretPos = Math.min(ctx.columnsPos + 1, tr.doc.content.size);
  tr.setSelection(TextSelection.near(tr.doc.resolve(caretPos), 1));
  view.dispatch(closeHistory(tr.scrollIntoView()));
  return true;
}

/** 删除整组分栏容器；若为 `NON_EMPTY_CONTAINER_PARENTS` 的最后子块则自动补回空段落。 */
export function removeColumnsBlock(view: EditorView): boolean {
  const ctx = findColumnsContext(view.state);
  if (!ctx) return false;
  if (!canDeleteBlockAt(view.state, ctx.columnsPos)) return false;
  const tr = deleteBlockTransaction(view.state, ctx.columnsPos);
  if (!tr) return false;
  view.dispatch(closeHistory(tr.scrollIntoView()));
  return true;
}
