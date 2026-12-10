// 编辑器 DOM 可见性守卫与折叠/切页清理协同纯工具（P2-T129）。
// 统一过滤未挂载、折叠态 <details:not([open])> 正文、非激活 .kdoc-tab、
// [hidden]/display:none/visibility:hidden 祖先以及零尺寸矩形节点。

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Selection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

export const EDITOR_VISIBILITY_SYNC_EVENT = "kdoc-editor-visibility-sync";

function resolveElement(node: Node | null | undefined): HTMLElement | null {
  if (!node) return null;
  const nodeType = (node as { nodeType?: number }).nodeType;
  if (nodeType === 3 || nodeType === 8) {
    return node.parentElement ?? null;
  }
  if (
    nodeType === 1 ||
    typeof (node as HTMLElement).hasAttribute === "function" ||
    typeof (node as HTMLElement).getBoundingClientRect === "function"
  ) {
    return node as HTMLElement;
  }
  return node.parentElement ?? null;
}

/**
 * 派发编辑器可见性同步事件（折叠 `<details>` / 切换 `.kdoc-tabs` 时调用），
 * 让 `TableInsertGuide`、`TablePopToolbar`、块轨与局部浮层即时清理隐藏目标。
 */
export function dispatchEditorVisibilitySync(
  target: HTMLElement | null | undefined,
): void {
  if (!target || typeof CustomEvent !== "function") return;
  if (typeof target.dispatchEvent !== "function") return;
  try {
    target.dispatchEvent(
      new CustomEvent(EDITOR_VISIBILITY_SYNC_EVENT, { bubbles: true }),
    );
  } catch {
    // 忽略离线单测 stub 不支持 CustomEvent 派发的情况。
  }
}

/**
 * 统一判定编辑器内 DOM 节点当前是否真实可见、可交互：
 * - 拒绝未挂载或不在 `editorRoot` 内的节点；
 * - 拒绝位于折叠 `<details:not([open])>` 正文区内的节点（保留 `<summary>` 与 `<details>` 自身）；
 * - 拒绝位于非激活 `.kdoc-tab`（`[hidden]` 或 `data-kdoc-tabs-active` 索引不匹配）内的节点；
 * - 拒绝 `[hidden]` / `display: none` / `visibility: hidden` 祖先内节点；
 * - 在真实布局舞台（`editorRoot` 具有正尺寸矩形）下拒绝零宽高元素。
 */
export function isDomNodeVisibleInEditor(
  node: Node | null | undefined,
  editorRoot: HTMLElement | null | undefined,
): boolean {
  if (!node || !editorRoot) return false;
  if (!node.isConnected || !editorRoot.isConnected) return false;

  const el = resolveElement(node);
  if (!el) return false;
  if (typeof editorRoot.contains === "function" && !editorRoot.contains(el)) {
    return false;
  }

  let cur: HTMLElement | null = el;
  while (cur) {
    if (
      cur !== editorRoot &&
      ((typeof cur.hasAttribute === "function" && cur.hasAttribute("hidden")) ||
        Boolean(cur.classList?.contains("kdoc-folded-hidden")))
    ) {
      return false;
    }

    if (cur !== editorRoot) {
      const parent = cur.parentElement;
      if (parent && parent.tagName?.toLowerCase() === "details") {
        const isSummary =
          cur.tagName?.toLowerCase() === "summary" ||
          Boolean(cur.classList?.contains("kdoc-details-summary"));
        const isOpen =
          Boolean((parent as HTMLDetailsElement).open) ||
          (typeof parent.hasAttribute === "function" &&
            parent.hasAttribute("open"));
        if (!isSummary && !isOpen) {
          return false;
        }
      }
    }

    if (cur.classList?.contains("kdoc-tab")) {
      const panels = cur.parentElement;
      const tabs = panels?.parentElement;
      if (
        panels?.classList?.contains("kdoc-tabs-panels") &&
        tabs?.classList?.contains("kdoc-tabs")
      ) {
        const activeRaw = tabs.getAttribute("data-kdoc-tabs-active");
        if (activeRaw !== null) {
          const activeIndex = Number(activeRaw);
          const tabSiblings = Array.from(panels.children).filter((child) =>
            child.classList?.contains("kdoc-tab"),
          );
          const idx = tabSiblings.indexOf(cur);
          // styles.css 对 0..11 页签按 data-kdoc-tabs-active 隐藏非激活项
          if (
            idx >= 0 &&
            idx < 12 &&
            Number.isFinite(activeIndex) &&
            idx !== activeIndex
          ) {
            return false;
          }
        }
      }
    }

    if (typeof getComputedStyle === "function") {
      try {
        const style = getComputedStyle(cur as Element);
        if (
          style &&
          (style.display === "none" || style.visibility === "hidden")
        ) {
          return false;
        }
      } catch {
        // 最小 stub 元素不可计算样式时忽略，保留上层属性判断。
      }
    }

    if (cur === editorRoot) break;
    cur = cur.parentElement ?? null;
  }

  if (
    typeof editorRoot.getBoundingClientRect === "function" &&
    typeof el.getBoundingClientRect === "function"
  ) {
    const stageRect = editorRoot.getBoundingClientRect();
    if (stageRect.width > 0 && stageRect.height > 0) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      if (
        typeof el.getClientRects === "function" &&
        el.getClientRects().length === 0
      ) {
        return false;
      }
    }
  }

  return true;
}

/**
 * 判断选区当前是否落在容器节点正文内部（不含选中容器节点自身）。
 */
export function isSelectionInsideContainer(
  state: EditorState,
  containerPos: number,
  containerNode: ProseMirrorNode,
): boolean {
  const { selection } = state;
  const end = containerPos + containerNode.nodeSize;
  if (selection instanceof NodeSelection && selection.from === containerPos) {
    return false;
  }
  return (
    (selection.from > containerPos && selection.from < end) ||
    (selection.to > containerPos && selection.to < end)
  );
}

/**
 * 判断目标选区在编辑器 DOM 中是否处于闭合 `<details:not([open])>` 或非激活 `.kdoc-tab` 内。
 */
function isResolvedPosVisible(
  view: EditorView,
  pos: number,
  editorRoot: HTMLElement,
): boolean {
  try {
    const domAt = view.domAtPos(pos);
    return isDomNodeVisibleInEditor(domAt.node, editorRoot);
  } catch {
    return false;
  }
}

/**
 * 将落在即将折叠的容器正文内的 ProseMirror 选区安全移出到容器外相邻可见块
 * （或选中容器节点自身），避免折叠后选区/气泡/表格导轨滞留隐藏区域。
 */
export function moveSelectionOutOfContainer(
  view: EditorView,
  containerPos: number,
  containerNode: ProseMirrorNode,
): boolean {
  if (view.isDestroyed || !view.editable) return false;
  if (!isSelectionInsideContainer(view.state, containerPos, containerNode)) {
    return false;
  }

  const { doc } = view.state;
  const end = Math.min(containerPos + containerNode.nodeSize, doc.content.size);
  let nextSelection: Selection | null = null;

  if (end < doc.content.size) {
    const candidate = Selection.findFrom(doc.resolve(end), 1);
    if (
      candidate &&
      candidate.from >= end &&
      isResolvedPosVisible(view, candidate.from, view.dom)
    ) {
      nextSelection = candidate;
    }
  }

  if (!nextSelection && containerPos > 0) {
    const candidate = Selection.findFrom(doc.resolve(containerPos), -1);
    if (
      candidate &&
      candidate.to <= containerPos &&
      isResolvedPosVisible(view, candidate.from, view.dom)
    ) {
      nextSelection = candidate;
    }
  }

  if (!nextSelection) {
    try {
      nextSelection = NodeSelection.create(doc, containerPos);
    } catch {
      nextSelection = Selection.atStart(doc);
    }
  }

  view.dispatch(view.state.tr.setSelection(nextSelection));
  return true;
}
