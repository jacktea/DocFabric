// 标题与嵌套列表项的视图层折叠插件及坐标测量纯逻辑：
// - 不修改 KDoc 文档、不写入历史栈（addToHistory: false），仅通过 Decoration.node
//   隐藏下级块，保留编号、TOC 与所有导出语义；
// - 标题：存在后续同级前/子级块时允许折叠；
// - 列表项（listItem / taskItem）：仅当包含下级列表（bulletList / orderedList / taskList）时允许折叠。

import type { Editor } from "@tiptap/core";
import { normalizeHeadingLevel } from "@docfabric/kdoc-renderer";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { safeNodeAt } from "./blockRail.ts";
import {
  dispatchEditorVisibilitySync,
  isDomNodeVisibleInEditor,
} from "./domVisibility.ts";

export const FOLDED_HIDDEN_CLASS = "kdoc-folded-hidden";
export const FOLD_COLLAPSED_CLASS = "kdoc-fold-collapsed";

const LIST_CONTAINER_TYPES: ReadonlySet<string> = new Set([
  "bulletList",
  "orderedList",
  "taskList",
]);

const LIST_ITEM_TYPES: ReadonlySet<string> = new Set(["listItem", "taskItem"]);

export interface HiddenRange {
  from: number;
  to: number;
}

export interface FoldableRange {
  pos: number;
  kind: "heading" | "listItem";
  id: string | null;
  hiddenRanges: HiddenRange[];
}

export interface FoldAnchorBox {
  pos: number;
  kind: "heading" | "listItem";
  top: number;
  left: number;
  line: number;
}

export interface BlockFoldState {
  collapsedIds: ReadonlySet<string>;
  collapsedPositions: ReadonlySet<number>;
  decorations: DecorationSet;
}

type BlockFoldMeta =
  | { type: "toggle"; pos: number }
  | { type: "set"; pos: number; collapsed: boolean }
  | { type: "unfoldForSelection" }
  | { type: "clear" };

export const blockFoldKey = new PluginKey<BlockFoldState>("kdocBlockFold");

function nodeIdOf(node: ProseMirrorNode | null | undefined): string | null {
  const id = node?.attrs?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * 计算 `pos` 处节点是否具备可折叠的“下级”元素及其隐藏范围：
 * - `heading`：同一父容器内，到下一个同级或更高级标题（`level <= currentLevel`）前的所有后续兄弟块；
 * - `listItem` / `taskItem`：直接子元素中包含嵌套列表（`bulletList` / `orderedList` / `taskList`）时，
 *   隐藏该列表项内的下级列表子节点。
 */
/**
 * 在文档顶层序列中从 `startIndex` 开始向后扫描，把被 `level` 标题覆盖的范围
 * 写入 `out`；透明穿透 `section` 容器（仅当整个 `section` 均位于折叠范围内时
 * 整块隐藏以同时收起其头尾插槽，中途遇到停止标题则仅隐藏其前方的子块）。
 */
function appendFollowingDocFoldRanges(
  doc: ProseMirrorNode,
  startIndex: number,
  startCursor: number,
  level: number,
  out: HiddenRange[],
): void {
  let cursor = startCursor;
  for (let k = startIndex; k < doc.childCount; k += 1) {
    const nextTop = doc.child(k);
    if (nextTop.type.name === "section") {
      const childRanges: HiddenRange[] = [];
      let stopInsideSection = false;
      let childCursor = cursor + 1;
      for (let m = 0; m < nextTop.childCount; m += 1) {
        const sub = nextTop.child(m);
        if (
          sub.type.name === "heading" &&
          normalizeHeadingLevel(sub.attrs?.level) <= level
        ) {
          stopInsideSection = true;
          break;
        }
        childRanges.push({
          from: childCursor,
          to: childCursor + sub.nodeSize,
        });
        childCursor += sub.nodeSize;
      }
      if (stopInsideSection) {
        out.push(...childRanges);
        return;
      }
      out.push({ from: cursor, to: cursor + nextTop.nodeSize });
      cursor += nextTop.nodeSize;
      continue;
    }
    if (
      nextTop.type.name === "heading" &&
      normalizeHeadingLevel(nextTop.attrs?.level) <= level
    ) {
      return;
    }
    out.push({ from: cursor, to: cursor + nextTop.nodeSize });
    cursor += nextTop.nodeSize;
  }
}

export function foldableRangeAt(
  doc: ProseMirrorNode,
  pos: number,
): FoldableRange | null {
  const node = safeNodeAt(doc, pos);
  if (!node) return null;

  if (node.type.name === "heading") {
    let $pos;
    try {
      $pos = doc.resolve(pos);
    } catch {
      return null;
    }
    const parent = $pos.parent;
    const index = $pos.index();
    const level = normalizeHeadingLevel(node.attrs?.level);
    const hiddenRanges: HiddenRange[] = [];

    if (parent.type.name === "doc" && $pos.depth === 0) {
      appendFollowingDocFoldRanges(
        doc,
        index + 1,
        pos + node.nodeSize,
        level,
        hiddenRanges,
      );
    } else {
      let stoppedByHeading = false;
      let cursor = pos + node.nodeSize;
      for (let j = index + 1; j < parent.childCount; j += 1) {
        const sibling = parent.child(j);
        if (
          sibling.type.name === "heading" &&
          normalizeHeadingLevel(sibling.attrs?.level) <= level
        ) {
          stoppedByHeading = true;
          break;
        }
        hiddenRanges.push({ from: cursor, to: cursor + sibling.nodeSize });
        cursor += sibling.nodeSize;
      }

      // section 仅作逻辑分组标签，不改变标题在文档大纲中的折叠作用域：
      // 若当前 section 内未遇到同级/更高级标题，则继续穿透后续顶层块与 section。
      if (
        !stoppedByHeading &&
        parent.type.name === "section" &&
        $pos.depth === 1
      ) {
        appendFollowingDocFoldRanges(
          doc,
          $pos.index(0) + 1,
          $pos.after(1),
          level,
          hiddenRanges,
        );
      }
    }

    if (hiddenRanges.length === 0) return null;
    return {
      pos,
      kind: "heading",
      id: nodeIdOf(node),
      hiddenRanges,
    };
  }

  if (LIST_ITEM_TYPES.has(node.type.name)) {
    const hiddenRanges: HiddenRange[] = [];
    let cursor = pos + 1;
    for (let i = 0; i < node.childCount; i += 1) {
      const child = node.child(i);
      if (LIST_CONTAINER_TYPES.has(child.type.name)) {
        hiddenRanges.push({ from: cursor, to: cursor + child.nodeSize });
      }
      cursor += child.nodeSize;
    }
    if (hiddenRanges.length === 0) return null;
    return {
      pos,
      kind: "listItem",
      id: nodeIdOf(node),
      hiddenRanges,
    };
  }

  return null;
}

export function canFoldNodeAt(doc: ProseMirrorNode, pos: number): boolean {
  return foldableRangeAt(doc, pos) !== null;
}

function isEntryCollapsed(
  node: ProseMirrorNode,
  pos: number,
  ids: ReadonlySet<string>,
  positions: ReadonlySet<number>,
): boolean {
  const id = nodeIdOf(node);
  if (id) return ids.has(id);
  return positions.has(pos);
}

export function isNodeFolded(state: EditorState, pos: number): boolean {
  const pluginState = blockFoldKey.getState(state);
  if (!pluginState) return false;
  const node = safeNodeAt(state.doc, pos);
  if (!node) return false;
  if (
    !isEntryCollapsed(
      node,
      pos,
      pluginState.collapsedIds,
      pluginState.collapsedPositions,
    )
  ) {
    return false;
  }
  return canFoldNodeAt(state.doc, pos);
}

function buildFoldDecorations(
  doc: ProseMirrorNode,
  collapsedIds: ReadonlySet<string>,
  collapsedPositions: ReadonlySet<number>,
): DecorationSet {
  if (collapsedIds.size === 0 && collapsedPositions.size === 0) {
    return DecorationSet.empty;
  }
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") return false;
    if (node.type.name !== "heading" && !LIST_ITEM_TYPES.has(node.type.name)) {
      return true;
    }
    if (!isEntryCollapsed(node, pos, collapsedIds, collapsedPositions)) {
      return LIST_ITEM_TYPES.has(node.type.name);
    }
    const range = foldableRangeAt(doc, pos);
    if (!range) {
      return LIST_ITEM_TYPES.has(node.type.name);
    }
    decos.push(
      Decoration.node(pos, pos + node.nodeSize, {
        class: FOLD_COLLAPSED_CLASS,
      }),
    );
    for (const hidden of range.hiddenRanges) {
      decos.push(
        Decoration.node(hidden.from, hidden.to, {
          class: FOLDED_HIDDEN_CLASS,
        }),
      );
    }
    return LIST_ITEM_TYPES.has(node.type.name);
  });
  return decos.length > 0
    ? DecorationSet.create(doc, decos)
    : DecorationSet.empty;
}

function selectionInsideRanges(
  state: EditorState,
  ranges: readonly HiddenRange[],
): boolean {
  const { selection } = state;
  const from = selection.from;
  const to = selection.to;
  for (const r of ranges) {
    if (selection instanceof NodeSelection) {
      if (from >= r.from && to <= r.to) return true;
    } else if (
      (from > r.from && from < r.to) ||
      (to > r.from && to < r.to) ||
      (from <= r.from && to >= r.to)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 切换 `pos` 处标题或列表项的折叠态。
 * 若收起时当前光标/选区正位于即将隐藏的下级范围内，则将选区安全移回自身标题/首行末尾。
 */
export function toggleFoldAt(view: EditorView, pos: number): boolean {
  const range = foldableRangeAt(view.state.doc, pos);
  if (!range) return false;
  const willCollapse = !isNodeFolded(view.state, pos);
  let tr = view.state.tr
    .setMeta(blockFoldKey, { type: "toggle", pos } satisfies BlockFoldMeta)
    .setMeta("addToHistory", false);

  if (willCollapse && selectionInsideRanges(view.state, range.hiddenRanges)) {
    const node = safeNodeAt(view.state.doc, pos);
    if (node) {
      const safeTarget =
        range.kind === "heading"
          ? pos + Math.max(1, node.nodeSize - 1)
          : pos + 1 + Math.max(1, (node.firstChild?.nodeSize ?? 2) - 1);
      try {
        const resolved = view.state.doc.resolve(
          Math.min(safeTarget, view.state.doc.content.size),
        );
        tr = tr.setSelection(TextSelection.near(resolved, -1));
      } catch {
        // 保持选区原样（极端只读或非文本容器场景）
      }
    }
  }

  view.dispatch(tr);
  dispatchEditorVisibilitySync(view.dom);
  return true;
}

function applyToggleToSets(
  doc: ProseMirrorNode,
  pos: number,
  ids: Set<string>,
  positions: Set<number>,
  forceState?: boolean,
) {
  const node = safeNodeAt(doc, pos);
  if (!node) return;
  const id = nodeIdOf(node);
  if (id) {
    const currently = ids.has(id);
    const next = forceState ?? !currently;
    if (next) ids.add(id);
    else ids.delete(id);
  } else {
    const currently = positions.has(pos);
    const next = forceState ?? !currently;
    if (next) positions.add(pos);
    else positions.delete(pos);
  }
}

export function blockFoldPlugin(): Plugin<BlockFoldState> {
  return new Plugin<BlockFoldState>({
    key: blockFoldKey,
    state: {
      init(_config, _state) {
        return {
          collapsedIds: new Set<string>(),
          collapsedPositions: new Set<number>(),
          decorations: DecorationSet.empty,
        };
      },
      apply(tr, value, _oldState, newState) {
        let nextIds = new Set(value.collapsedIds);
        let nextPositions = new Set<number>();
        if (tr.docChanged) {
          for (const pos of value.collapsedPositions) {
            const mapped = tr.mapping.mapResult(pos, 1);
            if (!mapped.deleted) nextPositions.add(mapped.pos);
          }
        } else {
          nextPositions = new Set(value.collapsedPositions);
        }

        const meta = tr.getMeta(blockFoldKey) as BlockFoldMeta | undefined;
        let changed = tr.docChanged;

        if (meta) {
          if (meta.type === "clear") {
            if (nextIds.size > 0 || nextPositions.size > 0) {
              nextIds.clear();
              nextPositions.clear();
              changed = true;
            }
          } else if (meta.type === "toggle") {
            if (canFoldNodeAt(newState.doc, meta.pos)) {
              applyToggleToSets(newState.doc, meta.pos, nextIds, nextPositions);
              changed = true;
            }
          } else if (meta.type === "set") {
            if (!meta.collapsed || canFoldNodeAt(newState.doc, meta.pos)) {
              applyToggleToSets(
                newState.doc,
                meta.pos,
                nextIds,
                nextPositions,
                meta.collapsed,
              );
              changed = true;
            }
          } else if (meta.type === "unfoldForSelection") {
            newState.doc.descendants((node, pos) => {
              if (node.type.name === "codeBlock") return false;
              if (
                node.type.name !== "heading" &&
                !LIST_ITEM_TYPES.has(node.type.name)
              ) {
                return true;
              }
              if (!isEntryCollapsed(node, pos, nextIds, nextPositions)) {
                return LIST_ITEM_TYPES.has(node.type.name);
              }
              const range = foldableRangeAt(newState.doc, pos);
              if (
                range &&
                selectionInsideRanges(newState, range.hiddenRanges)
              ) {
                applyToggleToSets(
                  newState.doc,
                  pos,
                  nextIds,
                  nextPositions,
                  false,
                );
                changed = true;
              }
              return LIST_ITEM_TYPES.has(node.type.name);
            });
          }
        }

        if (!changed) return value;
        return {
          collapsedIds: nextIds,
          collapsedPositions: nextPositions,
          decorations: buildFoldDecorations(
            newState.doc,
            nextIds,
            nextPositions,
          ),
        };
      },
    },
    appendTransaction(transactions, oldState, newState) {
      if (transactions.some((tr) => Boolean(tr.getMeta(blockFoldKey)))) {
        return undefined;
      }
      const pluginState = blockFoldKey.getState(newState);
      if (
        !pluginState ||
        (pluginState.collapsedIds.size === 0 &&
          pluginState.collapsedPositions.size === 0)
      ) {
        return undefined;
      }
      if (oldState.selection.eq(newState.selection)) return undefined;

      let hiddenHit = false;
      newState.doc.descendants((node, pos) => {
        if (hiddenHit) return false;
        if (node.type.name === "codeBlock") return false;
        if (
          node.type.name !== "heading" &&
          !LIST_ITEM_TYPES.has(node.type.name)
        ) {
          return true;
        }
        if (
          isEntryCollapsed(
            node,
            pos,
            pluginState.collapsedIds,
            pluginState.collapsedPositions,
          )
        ) {
          const range = foldableRangeAt(newState.doc, pos);
          if (range && selectionInsideRanges(newState, range.hiddenRanges)) {
            hiddenHit = true;
            return false;
          }
        }
        return LIST_ITEM_TYPES.has(node.type.name);
      });

      if (!hiddenHit) return undefined;
      return newState.tr
        .setMeta(blockFoldKey, {
          type: "unfoldForSelection",
        } satisfies BlockFoldMeta)
        .setMeta("addToHistory", false);
    },
    props: {
      decorations(state) {
        return blockFoldKey.getState(state)?.decorations ?? DecorationSet.empty;
      },
    },
  });
}

function measureLeadLineMetrics(
  liDom: HTMLElement,
  pageRect: DOMRect,
): { top: number; height: number; line: number; markerLeft: number } {
  let leadEl: HTMLElement = liDom;
  for (let i = 0; i < liDom.children.length; i += 1) {
    const child = liDom.children[i];
    if (
      child instanceof HTMLElement &&
      !child.matches("ul, ol, .kdoc-ol-marker-btn, .ProseMirror-widget")
    ) {
      leadEl = child;
      break;
    }
  }
  const leadRect = leadEl.getBoundingClientRect();
  const style = getComputedStyle(leadEl);
  const rawLineHeight = parseFloat(style.lineHeight);
  const lineHeight =
    Number.isFinite(rawLineHeight) && rawLineHeight > 0
      ? rawLineHeight
      : (parseFloat(style.fontSize) || 16) * 1.75;
  const inset =
    (parseFloat(style.paddingTop) || 0) +
    (parseFloat(style.borderTopWidth) || 0);
  const centerFromTop =
    inset +
    (Number.isFinite(lineHeight)
      ? Math.min(lineHeight, leadRect.height)
      : leadRect.height) /
      2;

  const listParent = liDom.parentElement;
  const markerBtn = liDom.querySelector<HTMLElement>(
    ":scope > .kdoc-ol-marker-btn",
  );
  let markerLeftViewport = liDom.getBoundingClientRect().left;
  if (
    listParent &&
    listParent.matches("ul, ol") &&
    !liDom.matches("[data-type='taskItem'], .kdoc-task")
  ) {
    markerLeftViewport = Math.min(
      markerLeftViewport,
      listParent.getBoundingClientRect().left,
    );
  }
  if (markerBtn) {
    const mr = markerBtn.getBoundingClientRect();
    if (mr.width > 0) {
      markerLeftViewport = Math.min(markerLeftViewport, mr.left);
    }
  }

  return {
    top: leadRect.top - pageRect.top,
    height: leadRect.height,
    line: centerFromTop,
    markerLeft: markerLeftViewport - pageRect.left,
  };
}

/**
 * 测量某列表项首行在 `page` 坐标系内相对其所属块顶部（`blockTop`）的垂直中心偏移，
 * 用于将顶层列表手柄 `[123 :::]` 同步对齐到当前悬浮的列表项行。
 */
export function measureListItemLineOffset(
  editor: Editor,
  page: HTMLElement,
  blockTop: number,
  itemPos: number,
): number | null {
  const dom = editor.view.nodeDOM(itemPos);
  if (!(dom instanceof HTMLElement) || !isDomNodeVisibleInEditor(dom, page)) {
    return null;
  }
  const pageRect = page.getBoundingClientRect();
  const metrics = measureLeadLineMetrics(dom, pageRect);
  return metrics.top - blockTop + metrics.line;
}

/**
 * 按指针坐标查找当前悬浮的可见 `listItem` / `taskItem` 位置（基于其首行垂直区间及所属列表的左侧热区）。
 * 指针向左移动到折叠标识或块手柄走廊时仍保持命中，避免闪烁或跳变。
 */
export function listItemPosAtPoint(
  editor: Editor,
  page: HTMLElement,
  clientX: number,
  clientY: number,
): number | null {
  if (!editor.view.dom.isConnected || !page.isConnected) return null;
  const pageRect = page.getBoundingClientRect();
  let best: { pos: number; depth: number; dy: number } | null = null;

  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") return false;
    if (!LIST_ITEM_TYPES.has(node.type.name)) return true;

    const dom = editor.view.nodeDOM(pos);
    if (!(dom instanceof HTMLElement) || !isDomNodeVisibleInEditor(dom, page)) {
      return false;
    }

    const metrics = measureLeadLineMetrics(dom, pageRect);
    const leadTop = pageRect.top + metrics.top;
    const leadBottom = leadTop + Math.max(metrics.height, 18);
    const liRect = dom.getBoundingClientRect();
    const leftBound = pageRect.left + metrics.markerLeft - 68;
    const rightBound = liRect.right + 12;

    if (clientX < leftBound || clientX > rightBound) return true;
    const dy =
      clientY < leadTop
        ? leadTop - clientY
        : clientY > leadBottom
          ? clientY - leadBottom
          : 0;
    if (dy <= 6) {
      const depth = editor.state.doc.resolve(pos).depth;
      if (
        !best ||
        depth > best.depth ||
        (depth === best.depth && dy < best.dy)
      ) {
        best = { pos, depth, dy };
      }
    }
    return true;
  });

  return best ? (best as { pos: number }).pos : null;
}

/** 测量节点左侧折叠标识的锚点坐标（右侧紧贴标题左缘或列表标记左缘）。 */
export function measureFoldAnchor(
  editor: Editor,
  page: HTMLElement,
  pos: number,
): FoldAnchorBox | null {
  const node = safeNodeAt(editor.state.doc, pos);
  if (!node || !canFoldNodeAt(editor.state.doc, pos)) return null;
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement) || !isDomNodeVisibleInEditor(dom, page)) {
    return null;
  }
  const pageRect = page.getBoundingClientRect();

  if (node.type.name === "heading") {
    const rect = dom.getBoundingClientRect();
    const style = getComputedStyle(dom);
    const rawLineHeight = parseFloat(style.lineHeight);
    const lineHeight =
      Number.isFinite(rawLineHeight) && rawLineHeight > 0
        ? rawLineHeight
        : (parseFloat(style.fontSize) || 16) * 1.4;
    const inset =
      (parseFloat(style.paddingTop) || 0) +
      (parseFloat(style.borderTopWidth) || 0);
    const line =
      inset +
      (Number.isFinite(lineHeight)
        ? Math.min(lineHeight, rect.height)
        : rect.height) /
        2;
    return {
      pos,
      kind: "heading",
      top: rect.top - pageRect.top,
      left: rect.left - pageRect.left - 8,
      line,
    };
  }

  if (LIST_ITEM_TYPES.has(node.type.name)) {
    const metrics = measureLeadLineMetrics(dom, pageRect);
    return {
      pos,
      kind: "listItem",
      top: metrics.top,
      left: metrics.markerLeft - 8,
      line: metrics.line,
    };
  }

  return null;
}

/** 收集当前文档中所有处于已折叠状态的可见标题与列表项锚点，用于在非 hover 态持续显示 `▶` 展开标识。 */
export function collectCollapsedFoldAnchors(
  editor: Editor,
  page: HTMLElement,
): FoldAnchorBox[] {
  const pluginState = blockFoldKey.getState(editor.state);
  if (
    !pluginState ||
    (pluginState.collapsedIds.size === 0 &&
      pluginState.collapsedPositions.size === 0)
  ) {
    return [];
  }
  const anchors: FoldAnchorBox[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") return false;
    if (node.type.name !== "heading" && !LIST_ITEM_TYPES.has(node.type.name)) {
      return true;
    }
    if (
      isEntryCollapsed(
        node,
        pos,
        pluginState.collapsedIds,
        pluginState.collapsedPositions,
      )
    ) {
      const box = measureFoldAnchor(editor, page, pos);
      if (box) anchors.push(box);
    }
    return LIST_ITEM_TYPES.has(node.type.name);
  });
  return anchors;
}
