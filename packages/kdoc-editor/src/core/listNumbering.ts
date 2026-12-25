import { formatOrderedMarker } from "@docfabric/kdoc-renderer";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { canJoin } from "@tiptap/pm/transform";
import {
  canEditBlockAt,
  getBlockPermissionVersion,
} from "./blockPermission.ts";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { openNumberingPopover } from "./numberingPopover.ts";
import { shortId } from "./shortId.ts";

export const MAX_ORDERED_LIST_START = 9_007_199_254_740_991;

export const orderedListNumberingKey = new PluginKey<DecorationSet>(
  "kdocOrderedListNumbering",
);

const defaultIdGenerator = () => `b_${shortId()}`;

export function isValidOrderedListStart(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_ORDERED_LIST_START
  );
}

/**
 * Return the position of the immediately preceding sibling `orderedList` in the
 * same parent container if `listPos` points to an `orderedList` that can join
 * with it; otherwise `null`.
 */
export function previousSiblingOrderedListPos(
  doc: ProseMirrorNode,
  listPos: number,
): number | null {
  if (
    !Number.isInteger(listPos) ||
    listPos < 0 ||
    listPos >= doc.content.size
  ) {
    return null;
  }
  const listNode = doc.nodeAt(listPos);
  if (!listNode || listNode.type.name !== "orderedList") return null;
  const $list = doc.resolve(listPos);
  const index = $list.index();
  if (index <= 0) return null;
  const prevNode = $list.parent.child(index - 1);
  if (prevNode.type.name !== "orderedList") return null;
  if (!canJoin(doc, listPos)) return null;
  return listPos - prevNode.nodeSize;
}

export function canContinuePreviousOrderedList(
  doc: ProseMirrorNode,
  listPos: number,
): boolean {
  return previousSiblingOrderedListPos(doc, listPos) !== null;
}

/**
 * Renumber an `orderedList` starting at `itemPos` (the position of a `listItem`
 * node inside an `orderedList`) to `nextNumber`:
 * - Index 0: updates `orderedList.attrs.start` in place.
 * - Index > 0: splits the `orderedList` into two adjacent `orderedList`s in one
 *   single Undo/Redo-able transaction; the first keeps its `id` & `start`, the
 *   second receives a new `id` and `start = nextNumber`, and every `listItem`
 *   retains its exact original `id` and nested content.
 */
export function setOrderedListItemNumber(
  state: EditorState,
  itemPos: number,
  nextNumber: number,
  generateId: () => string = defaultIdGenerator,
): Transaction | null {
  if (!isValidOrderedListStart(nextNumber)) return null;
  if (
    !Number.isInteger(itemPos) ||
    itemPos < 0 ||
    itemPos >= state.doc.content.size
  ) {
    return null;
  }
  const itemNode = state.doc.nodeAt(itemPos);
  if (!itemNode || itemNode.type.name !== "listItem") return null;

  const $pos = state.doc.resolve(itemPos);
  if ($pos.depth < 1) return null;
  const listNode = $pos.parent;
  if (listNode.type.name !== "orderedList") return null;

  const listPos = $pos.before($pos.depth);
  const itemIndex = $pos.index($pos.depth);
  const currentStart = isValidOrderedListStart(listNode.attrs?.start)
    ? listNode.attrs.start
    : 1;

  if (itemIndex === 0) {
    if (currentStart === nextNumber) return null;
    return closeHistory(
      state.tr.setNodeMarkup(listPos, undefined, {
        ...listNode.attrs,
        start: nextNumber,
      }),
    );
  }

  const beforeItems: ProseMirrorNode[] = [];
  const afterItems: ProseMirrorNode[] = [];
  for (let i = 0; i < listNode.childCount; i += 1) {
    if (i < itemIndex) beforeItems.push(listNode.child(i));
    else afterItems.push(listNode.child(i));
  }
  if (beforeItems.length === 0 || afterItems.length === 0) return null;

  const firstList = listNode.type.create(listNode.attrs, beforeItems);
  const existingId =
    typeof listNode.attrs?.id === "string" ? listNode.attrs.id : "";
  let secondId = generateId();
  if (secondId === existingId) {
    secondId = generateId();
  }
  const secondList = listNode.type.create(
    {
      ...listNode.attrs,
      id: secondId,
      start: nextNumber,
    },
    afterItems,
  );

  const listEnd = listPos + listNode.nodeSize;
  const selFrom = state.selection.from;
  const wasInsideList = selFrom > listPos && selFrom < listEnd;
  const relOffset = selFrom - listPos;

  const tr = state.tr.replaceWith(listPos, listEnd, [firstList, secondList]);
  if (wasInsideList) {
    // Splitting adds `</ol><ol>` (2 tokens) between beforeItems and afterItems.
    const splitBoundary =
      1 + beforeItems.reduce((sum, n) => sum + n.nodeSize, 0);
    const mappedSelPos =
      relOffset < splitBoundary
        ? listPos + relOffset
        : listPos + firstList.nodeSize + 1 + (relOffset - splitBoundary);
    const clamped = Math.max(
      listPos + 1,
      Math.min(mappedSelPos, tr.doc.content.size),
    );
    try {
      tr.setSelection(TextSelection.near(tr.doc.resolve(clamped), 1));
    } catch {
      // Keep ProseMirror's default selection if clamped position cannot hold text.
    }
  }
  return closeHistory(tr);
}

/**
 * Restart numbering at `itemPos` by resetting the item's number to `1`
 * (splitting into a new `orderedList` with `start = 1` when `itemIndex > 0`).
 */
export function restartOrderedListAtItem(
  state: EditorState,
  itemPos: number,
  generateId: () => string = defaultIdGenerator,
): Transaction | null {
  return setOrderedListItemNumber(state, itemPos, 1, generateId);
}

/**
 * Merge the `orderedList` at `listPos` into the immediately preceding sibling
 * `orderedList` in a single Undo/Redo-able transaction.
 */
export function continuePreviousOrderedList(
  state: EditorState,
  listPos: number,
): Transaction | null {
  if (!canContinuePreviousOrderedList(state.doc, listPos)) return null;
  return closeHistory(state.tr.join(listPos));
}

export interface OrderedListItemMarkerInfo {
  itemPos: number;
  listPos: number;
  itemId: string;
  itemIndex: number;
  start: number;
  number: number;
  orderedDepth: number;
  markerText: string;
  canContinue: boolean;
}

/**
 * Walk a ProseMirror document and compute marker metadata for every `listItem`
 * belonging to an `orderedList`. `orderedDepth` counts only ancestor `orderedList`
 * nodes so mixed `bulletList`/`orderedList` nesting follows ADR-067 §D2.
 */
export function computeOrderedListMarkers(
  doc: ProseMirrorNode,
): OrderedListItemMarkerInfo[] {
  const markers: OrderedListItemMarkerInfo[] = [];

  const walk = (
    node: ProseMirrorNode,
    nodePos: number,
    orderedDepth: number,
  ) => {
    if (node.type.name === "codeBlock") return;
    if (node.type.name === "orderedList") {
      const start = isValidOrderedListStart(node.attrs?.start)
        ? node.attrs.start
        : 1;
      const canContinue = canContinuePreviousOrderedList(doc, nodePos);
      let childOffset = nodePos + 1;
      for (let i = 0; i < node.childCount; i += 1) {
        const item = node.child(i);
        if (item.type.name === "listItem") {
          const number = start + i;
          const markerText = formatOrderedMarker(number, orderedDepth);
          const itemId =
            typeof item.attrs?.id === "string" && item.attrs.id
              ? item.attrs.id
              : `item-${childOffset}`;
          markers.push({
            itemPos: childOffset,
            listPos: nodePos,
            itemId,
            itemIndex: i,
            start,
            number,
            orderedDepth,
            markerText,
            canContinue: i === 0 && canContinue,
          });
        }
        walk(item, childOffset, orderedDepth + 1);
        childOffset += item.nodeSize;
      }
      return;
    }

    let childOffset = nodePos + (node.type.name === "doc" ? 0 : 1);
    for (let i = 0; i < node.childCount; i += 1) {
      const child = node.child(i);
      walk(child, childOffset, orderedDepth);
      childOffset += child.nodeSize;
    }
  };

  walk(doc, 0, 0);
  return markers;
}

function resolveLiveOrderedItemContext(
  doc: ProseMirrorNode,
  widgetPos: number,
): {
  itemPos: number;
  listPos: number;
  itemIndex: number;
  orderedDepth: number;
  currentNumber: number;
  canContinue: boolean;
} | null {
  if (widgetPos < 0 || widgetPos > doc.content.size) return null;
  const $pos = doc.resolve(widgetPos);
  for (let d = $pos.depth; d >= 2; d -= 1) {
    const item = $pos.node(d);
    const list = $pos.node(d - 1);
    if (item.type.name === "listItem" && list.type.name === "orderedList") {
      const itemPos = $pos.before(d);
      const listPos = $pos.before(d - 1);
      const itemIndex = $pos.index(d - 1);
      const start = isValidOrderedListStart(list.attrs?.start)
        ? list.attrs.start
        : 1;
      let orderedDepth = 0;
      for (let anc = 1; anc < d - 1; anc += 1) {
        if ($pos.node(anc).type.name === "orderedList") orderedDepth += 1;
      }
      return {
        itemPos,
        listPos,
        itemIndex,
        orderedDepth,
        currentNumber: start + itemIndex,
        canContinue:
          itemIndex === 0 && canContinuePreviousOrderedList(doc, listPos),
      };
    }
  }
  return null;
}

export function buildOrderedListDecorations(
  state: EditorState,
  generateId: () => string = defaultIdGenerator,
): DecorationSet {
  const markers = computeOrderedListMarkers(state.doc);
  if (markers.length === 0) return DecorationSet.empty;

  const decorations = markers.map((info) => {
    const canEdit = canEditBlockAt(state, info.itemPos);
    return Decoration.widget(
      info.itemPos + 1,
      (view: EditorView, getPos: () => number | undefined) => {
        const button = view.dom.ownerDocument.createElement("button");
        button.type = "button";
        button.className = "kdoc-ol-marker-btn";
        button.setAttribute("contenteditable", "false");
        button.setAttribute("data-ol-item-pos", String(info.itemPos));
        button.setAttribute("data-ol-depth", String(info.orderedDepth));
        button.setAttribute("data-ol-number", String(info.number));
        button.setAttribute("aria-haspopup", "dialog");
        button.setAttribute("aria-expanded", "false");
        button.setAttribute(
          "aria-label",
          `列表编号 ${info.markerText}，点击调整编号`,
        );
        button.textContent = info.markerText;
        if (!view.editable || !canEdit) {
          button.disabled = true;
          button.tabIndex = -1;
        }
        button.addEventListener("mousedown", (event) => {
          event.preventDefault();
        });
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!view.editable) return;
          const widgetPos = getPos();
          if (typeof widgetPos !== "number") return;
          const ctx = resolveLiveOrderedItemContext(view.state.doc, widgetPos);
          if (!ctx || !canEditBlockAt(view.state, ctx.itemPos)) return;

          const actions = [
            {
              id: "restart",
              label: "开始新列表",
              hint: formatOrderedMarker(1, ctx.orderedDepth),
              onSelect: () => {
                const tr = restartOrderedListAtItem(
                  view.state,
                  ctx.itemPos,
                  generateId,
                );
                if (tr) view.dispatch(tr);
              },
            },
            ...(ctx.canContinue
              ? [
                  {
                    id: "continue",
                    label: "继续上一列表",
                    onSelect: () => {
                      const tr = continuePreviousOrderedList(
                        view.state,
                        ctx.listPos,
                      );
                      if (tr) view.dispatch(tr);
                    },
                  },
                ]
              : []),
          ];

          openNumberingPopover({
            view,
            marker: button,
            ariaLabel: `调整列表编号（当前 ${formatOrderedMarker(
              ctx.currentNumber,
              ctx.orderedDepth,
            )}）`,
            initialNumber: ctx.currentNumber,
            maxNumber: MAX_ORDERED_LIST_START,
            previewNumber: (val) => formatOrderedMarker(val, ctx.orderedDepth),
            actions,
            onSubmitNumber: (val) => {
              const tr = setOrderedListItemNumber(
                view.state,
                ctx.itemPos,
                val,
                generateId,
              );
              if (tr) {
                view.dispatch(tr);
                return true;
              }
              return false;
            },
          });
        });
        return button;
      },
      {
        side: -1,
        ignoreSelection: true,
        key: `ol-${info.itemId}-${info.markerText}-${info.orderedDepth}-${info.canContinue ? 1 : 0}-${canEdit ? 1 : 0}`,
        stopEvent: (event) => {
          const target = event.target as HTMLElement | null;
          return Boolean(target?.closest?.(".kdoc-ol-marker-btn"));
        },
      },
    );
  });

  return DecorationSet.create(state.doc, decorations);
}

/**
 * ProseMirror plugin rendering interactive clickable markers on `orderedList`
 * items via non-persisted `contenteditable="false"` Widget Decorations.
 */
export function orderedListNumberingPlugin(
  generateId: () => string = defaultIdGenerator,
): Plugin {
  return new Plugin<DecorationSet>({
    key: orderedListNumberingKey,
    // P8-T019: decorations depend only on the doc. Selection/cursor movement
    // must reuse the cached set instead of walking every list on each key.
    state: {
      init: (_config, state) => buildOrderedListDecorations(state, generateId),
      apply(tr, value, oldState, newState) {
        if (
          !tr.docChanged &&
          getBlockPermissionVersion(oldState) ===
            getBlockPermissionVersion(newState)
        ) {
          return value;
        }
        return buildOrderedListDecorations(newState, generateId);
      },
    },
    props: {
      decorations(state) {
        return orderedListNumberingKey.getState(state) ?? DecorationSet.empty;
      },
    },
  });
}
