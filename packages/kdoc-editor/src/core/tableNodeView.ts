// 表格 NodeView：包裹容器 `.kdoc-table-scroll` 保留 `tabindex="0"` 以满足窄屏
// 横向滚动区域的键盘无障碍与 axe `scrollable-region-focusable`，同时在指针按下
// 阶段（capture pointerdown/mousedown）临时摘除 `tabindex` 并在释放后恢复。
//
// 为何必须由独立 NodeView 接管，而非仅在外部 DOM 事件里改动 `tabindex`：
// 1. `.kdoc-table-scroll` 位于可编辑的 `.tiptap` 根内部；若保留 `tabindex="0"`，
//    Chromium 在点击单元格（尤其空单元格）时会先把焦点抢到 `.kdoc-table-scroll`，
//    触发 `.tiptap` blur，ProseMirror 再把选区拉回上一次的位置。
// 2. 若仅靠全局监听器直接增删 `tabindex` 而不配合 NodeView `ignoreMutation`，
//    ProseMirror 的 DOMObserver 会把 `tabindex` 属性变化判定为编辑区脏变更并
//    阻止/回滚点击落点。由 NodeView 拥有 `.kdoc-table-scroll` 与 `<table>` 并忽略
//    外壳属性变更，`tbody`（`contentDOM`）中的选区与内容变更仍完全由 PM 正常处理。

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView, NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import { INDENT_STEP_EM } from "./blockFormat.ts";
import { borderCss } from "./border.ts";
import { resolvedTableColumnWidths } from "./tableColumnResize.ts";
import { tableWidthStyle } from "./tableDisplay.ts";

export interface TableDomAttributes {
  blockId: string | null;
  kind: string | null;
  sized: boolean;
  style: string | null;
}

export function buildTableDomAttributes(
  node: ProseMirrorNode,
): TableDomAttributes {
  const cols = resolvedTableColumnWidths(node);
  const tableWidthCss = cols ? tableWidthStyle(cols) : null;
  const styleParts = [
    ...(typeof node.attrs.align === "string" && node.attrs.align
      ? [`text-align: ${node.attrs.align}`]
      : []),
    ...(typeof node.attrs.indent === "number"
      ? [`margin-left: ${node.attrs.indent * INDENT_STEP_EM}em`]
      : []),
    ...[tableWidthCss, borderCss(node.attrs)].filter(
      (entry): entry is string => entry !== null,
    ),
  ];

  return {
    blockId:
      typeof node.attrs.id === "string" && node.attrs.id ? node.attrs.id : null,
    kind:
      typeof node.attrs.kind === "string" && node.attrs.kind
        ? node.attrs.kind
        : null,
    sized: Boolean(tableWidthCss),
    style: styleParts.length > 0 ? styleParts.join("; ") : null,
  };
}

export class TableNodeView implements NodeView {
  readonly dom: HTMLDivElement;
  readonly table: HTMLTableElement;
  readonly contentDOM: HTMLTableSectionElement;

  private node: ProseMirrorNode;
  private readonly view: EditorView | null;
  private readonly doc: Document;
  private restoreListenerAttached = false;

  constructor(props: { node: ProseMirrorNode; view?: EditorView }) {
    this.node = props.node;
    this.view = props.view ?? null;
    this.doc = this.view?.dom.ownerDocument ?? document;

    const scroll = this.doc.createElement("div");
    scroll.className = "kdoc-table-scroll";
    scroll.setAttribute("tabindex", "0");

    const table = this.doc.createElement("table");
    table.className = "kdoc-table";
    table.setAttribute("data-node", "table");

    const tbody = this.doc.createElement("tbody");
    table.appendChild(tbody);
    scroll.appendChild(table);

    this.dom = scroll;
    this.table = table;
    this.contentDOM = tbody;

    this.applyTableAttributes(props.node);

    this.dom.addEventListener("pointerdown", this.handlePointerDown, true);
    this.dom.addEventListener("mousedown", this.handlePointerDown, true);
  }

  private applyTableAttributes(node: ProseMirrorNode): void {
    const attrs = buildTableDomAttributes(node);
    this.table.className = "kdoc-table";
    this.table.setAttribute("data-node", "table");

    if (attrs.blockId) {
      this.table.setAttribute("data-block-id", attrs.blockId);
    } else {
      this.table.removeAttribute("data-block-id");
    }

    if (attrs.kind) {
      this.table.setAttribute("data-kind", attrs.kind);
    } else {
      this.table.removeAttribute("data-kind");
    }

    if (attrs.sized) {
      this.table.setAttribute("data-table-sized", "true");
    } else {
      this.table.removeAttribute("data-table-sized");
    }

    if (attrs.style) {
      this.table.setAttribute("style", attrs.style);
    } else {
      this.table.removeAttribute("style");
    }
  }

  private readonly handlePointerDown = (): void => {
    if (this.view && !this.view.editable) return;
    if (this.dom.hasAttribute("tabindex")) {
      this.dom.removeAttribute("tabindex");
    }
    this.attachRestoreListeners();
  };

  private readonly restoreTabIndex = (): void => {
    this.detachRestoreListeners();
    if (this.dom.getAttribute("tabindex") !== "0") {
      this.dom.setAttribute("tabindex", "0");
    }
  };

  private attachRestoreListeners(): void {
    if (this.restoreListenerAttached) return;
    this.restoreListenerAttached = true;
    this.doc.addEventListener("pointerup", this.restoreTabIndex, true);
    this.doc.addEventListener("pointercancel", this.restoreTabIndex, true);
    this.doc.addEventListener("mouseup", this.restoreTabIndex, true);
    this.doc.defaultView?.addEventListener("blur", this.restoreTabIndex);
  }

  private detachRestoreListeners(): void {
    if (!this.restoreListenerAttached) return;
    this.restoreListenerAttached = false;
    this.doc.removeEventListener("pointerup", this.restoreTabIndex, true);
    this.doc.removeEventListener("pointercancel", this.restoreTabIndex, true);
    this.doc.removeEventListener("mouseup", this.restoreTabIndex, true);
    this.doc.defaultView?.removeEventListener("blur", this.restoreTabIndex);
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.applyTableAttributes(node);
    return true;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    if (mutation.type === "selection") return false;
    if (
      mutation.type === "attributes" &&
      (mutation.target === this.dom || mutation.target === this.table)
    ) {
      return true;
    }
    return false;
  }

  destroy(): void {
    this.dom.removeEventListener("pointerdown", this.handlePointerDown, true);
    this.dom.removeEventListener("mousedown", this.handlePointerDown, true);
    this.detachRestoreListeners();
  }
}
