import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { ViewMutationRecord } from "@tiptap/pm/view";
import { CALLOUT_LABELS, type KdocUiLabels } from "@docfabric/kdoc-renderer";

function resolveCalloutKind(raw: unknown): string {
  return typeof raw === "string" && CALLOUT_LABELS[raw] ? raw : "info";
}

function resolveCalloutTitle(kind: string, labels: KdocUiLabels): string {
  return labels.callouts[kind] ?? CALLOUT_LABELS[kind] ?? kind;
}

/**
 * Callout 块节点视图：
 * 1. 将 `.kdoc-callout-title` 放在 ProseMirror `contentDOM` 之外，并按当前文档
 *    `locale` 对应的 `KdocUiLabels` 渲染标题；
 * 2. 支持宿主切换 `locale` 后由 `syncCalloutTitlesInRoot` 就地刷新标题，无需
 *    销毁或重建编辑器实例，也不触发 ProseMirror 脏标记。
 */
export class CalloutNodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;

  private titleEl: HTMLElement;
  private labelsRef: { current: KdocUiLabels };

  constructor(props: {
    node: ProseMirrorNode;
    labelsRef: { current: KdocUiLabels };
  }) {
    this.labelsRef = props.labelsRef;
    this.dom = document.createElement("aside");
    this.dom.className = "kdoc-callout";
    this.dom.setAttribute("data-node", "callout");

    this.titleEl = document.createElement("div");
    this.titleEl.className = "kdoc-callout-title";
    this.titleEl.setAttribute("contenteditable", "false");

    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "kdoc-callout-body";

    this.dom.append(this.titleEl, this.contentDOM);
    this.sync(props.node);
  }

  private sync(node: ProseMirrorNode) {
    const blockId = node.attrs?.id;
    if (typeof blockId === "string" && blockId) {
      if (this.dom.getAttribute("data-block-id") !== blockId) {
        this.dom.setAttribute("data-block-id", blockId);
      }
    } else if (this.dom.hasAttribute("data-block-id")) {
      this.dom.removeAttribute("data-block-id");
    }
    const kind = resolveCalloutKind(node.attrs?.kind);
    if (this.dom.getAttribute("data-kind") !== kind) {
      this.dom.setAttribute("data-kind", kind);
    }
    const title = resolveCalloutTitle(kind, this.labelsRef.current);
    if (this.titleEl.textContent !== title) {
      this.titleEl.textContent = title;
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "callout") return false;
    this.sync(node);
    return true;
  }

  stopEvent(): boolean {
    // `.kdoc-callout-title` 的点击选区/定位逻辑由 extensions.ts 全局
    // handleDOMEvents.mousedown 统一接管，正文事件同样交还 ProseMirror。
    return false;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    if (mutation.type === "selection") return false;
    return !this.contentDOM.contains(mutation.target);
  }
}

/** 将编辑器 DOM 中所有 Callout 的静态标题就地同步为最新语言标签。 */
export function syncCalloutTitlesInRoot(
  root: ParentNode,
  labels: KdocUiLabels,
): void {
  const callouts = root.querySelectorAll<HTMLElement>("aside.kdoc-callout");
  for (const calloutEl of callouts) {
    const kind = resolveCalloutKind(calloutEl.getAttribute("data-kind"));
    const title = resolveCalloutTitle(kind, labels);
    const candidates = calloutEl.querySelectorAll<HTMLElement>(
      ".kdoc-callout-title",
    );
    for (const titleEl of candidates) {
      if (titleEl.closest("aside.kdoc-callout") !== calloutEl) continue;
      if (titleEl.textContent !== title) {
        titleEl.textContent = title;
      }
    }
  }
}
