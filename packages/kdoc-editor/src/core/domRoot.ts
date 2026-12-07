// Shadow DOM 与常规 DOM 通用根节点解析工具（P2-T135）。
// 保证弹层 Portal 挂载、activeElement 焦点恢复、外部点击判定（composedPath）
// 以及滚动容器查找在 Light DOM 与 ShadowRoot（<kdoc-editor>）下均行为一致。

export type EditorRootNode = Document | ShadowRoot;

export function resolveEditorRootNode(
  node: Node | null | undefined,
): EditorRootNode | null {
  if (node && typeof node.getRootNode === "function") {
    const root = node.getRootNode();
    if (
      root &&
      (root === node.ownerDocument ||
        (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) ||
        "host" in (root as object))
    ) {
      return root as EditorRootNode;
    }
  }
  if (node?.ownerDocument) return node.ownerDocument;
  if (typeof document !== "undefined") return document;
  return null;
}

export function getActiveElementInRoot(
  node: Node | null | undefined,
): HTMLElement | null {
  const root = resolveEditorRootNode(node);
  const rootActive =
    root && "activeElement" in root ? root.activeElement : null;
  if (rootActive instanceof HTMLElement) {
    return rootActive;
  }
  if (
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement
  ) {
    return document.activeElement;
  }
  return null;
}

/**
 * 判定 DOM 事件是否发生在指定容器内部。
 * 优先读取 `composedPath()` 以穿透 Shadow DOM 的事件重定位（retargeting）。
 */
export function isEventInsideNode(
  event: Event,
  container: Node | null | undefined,
): boolean {
  if (!container) return false;
  if (typeof event.composedPath === "function") {
    const path = event.composedPath();
    if (path.includes(container)) return true;
  }
  const target = event.target;
  return target instanceof Node ? container.contains(target) : false;
}

/**
 * 为浮层 / Dialog / 取色器解析安全的 Portal 挂载容器：
 * - 若编辑器位于 ShadowRoot 内，挂载到 ShadowRoot 内专用 `.kdoc-editor-wc-portals`
 *   节点（或 ShadowRoot 自身），避免弹窗脱离 Shadow CSS 隔离；
 * - 否则回退到宿主 `ownerDocument.body`。
 */
export function resolvePortalContainer(
  node: Node | null | undefined,
): HTMLElement | null {
  const root = resolveEditorRootNode(node);
  if (
    root &&
    ((typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) ||
      "host" in (root as object))
  ) {
    const shadow = root as ShadowRoot;
    const existing = shadow.querySelector?.<HTMLElement>(
      "[data-kdoc-editor-portals]",
    );
    if (existing) return existing;
    const ownerDoc = node?.ownerDocument ?? shadow.ownerDocument ?? document;
    const portals = ownerDoc.createElement("div");
    portals.className = "kdoc-editor-portals";
    portals.setAttribute("data-kdoc-editor-portals", "");
    shadow.appendChild(portals);
    return portals;
  }
  if (node?.ownerDocument?.body) return node.ownerDocument.body;
  if (typeof document !== "undefined") return document.body;
  return null;
}

export function findNearestScrollParent(
  el: HTMLElement | null,
): HTMLElement | null {
  let cur = el?.parentElement ?? null;
  const view =
    el?.ownerDocument?.defaultView ??
    (typeof window !== "undefined" ? window : null);
  while (cur) {
    const overflowY = view?.getComputedStyle(cur).overflowY;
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
}
