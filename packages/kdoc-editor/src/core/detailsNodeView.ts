// 折叠块（details）编辑壳：<details> 元素本身归 NodeView 所有，展开状态
// 只存在于自有 dom（原生 open 语义），summary 点击由 NodeView 处理。
//
// 【关键约束】不能在 PM 管理的元素上写属性：contentDOM 内（含 contentDOM
// 的宿主元素本身）的属性变更会被 ProseMirror 当作内容变更——registerMutation
// 返回整节点区间 → markDirty → 重绘重建 DOM，属性丢失（2026-11-26 实证：
// 对 step 元素写属性后 PM 连元素一起替换）。首版 kdocDetailsToggle 插件把
// open 写在 PM 管理的 details 元素上，点击展开后立刻被 PM 重绘弹回（无法
// 展开）。summary 与 open 都在 NodeView 自有 DOM 上，PM 不参与。
//
// 共享渲染器输出 <details class="kdoc-details"><summary class="kdoc-details-
// summary">…（原生语义），编辑壳保留同样的类与结构，视觉/行为同源。

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  dispatchEditorVisibilitySync,
  moveSelectionOutOfContainer,
} from "./domVisibility.ts";

const summaryOf = (node: ProseMirrorNode): string =>
  typeof node.attrs.summary === "string" && node.attrs.summary
    ? node.attrs.summary
    : "详情";

export class DetailsNodeView {
  dom: HTMLDetailsElement;
  contentDOM: HTMLElement;

  private view: EditorView | null;
  private getPos: (() => number | undefined) | null;
  private summary: HTMLElement;

  constructor(props: {
    node: ProseMirrorNode;
    view?: EditorView;
    getPos?: () => number | undefined;
  }) {
    this.view = props.view ?? null;
    this.getPos = props.getPos ?? null;
    this.dom = document.createElement("details");
    this.dom.className = "kdoc-details";
    // NodeView 绕过 toDOM：补齐壳上与 toDOM 同形的块定位属性。
    const blockId = props.node.attrs?.id;
    if (typeof blockId === "string" && blockId)
      this.dom.setAttribute("data-block-id", blockId);
    this.dom.setAttribute("data-node", "details");
    this.summary = document.createElement("summary");
    this.summary.className = "kdoc-details-summary";
    // summary 在 contentDOM 之外，但 contenteditable 会从编辑根继承下来，
    // 显式关闭避免光标进入标题文本。
    this.summary.setAttribute("contenteditable", "false");
    this.summary.textContent = summaryOf(props.node);
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "kdoc-details-body";
    this.dom.append(this.summary, this.contentDOM);
    // 点击标题切换展开（preventDefault 抑制浏览器原生切换避免双重翻转；
    // stopEvent 让 PM 不处理 summary 上的事件）。若焦点当前在顶部工具条
    // 标题输入框，先失焦提交后再切换。
    this.summary.addEventListener("mousedown", (event) => {
      const active = document.activeElement;
      if (
        active &&
        typeof (active as HTMLElement).blur === "function" &&
        this.view &&
        !this.view.dom.contains(active)
      ) {
        (active as HTMLElement).blur();
      }
      event.preventDefault();
    });
    this.summary.addEventListener("click", (event) => {
      event.preventDefault();
      this.toggleOpen();
    });
    this.summary.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      this.toggleOpen();
    });
  }

  private toggleOpen() {
    this.dom.open = !this.dom.open;
    if (this.dom.open) {
      this.selectContent();
    } else {
      this.clearHiddenSelectionAndFocus();
    }
    dispatchEditorVisibilitySync(this.view?.dom ?? this.dom);
  }

  /**
   * 折叠时若 DOM 焦点或 ProseMirror 选区仍落在隐藏正文区内，安全失焦/移出，
   * 防止折叠后指向隐藏区域的表格导轨、选区气泡与局部手柄滞留。
   */
  private clearHiddenSelectionAndFocus() {
    if (typeof document !== "undefined") {
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        typeof active.blur === "function" &&
        this.contentDOM.contains(active)
      ) {
        active.blur();
      }
    }
    const view = this.view;
    if (!view || view.isDestroyed || !view.editable) return;
    const doc = view.state.doc;
    let pos: number | undefined;
    try {
      pos = this.getPos?.();
    } catch {
      pos = undefined;
    }
    if (typeof pos !== "number") {
      try {
        const innerPos = view.posAtDOM(this.contentDOM, 0);
        const $inner = doc.resolve(
          Math.max(0, Math.min(innerPos, doc.content.size)),
        );
        for (let d = $inner.depth; d >= 1; d -= 1) {
          if ($inner.node(d).type.name === "details") {
            pos = $inner.before(d);
            break;
          }
        }
      } catch {
        pos = undefined;
      }
    }
    if (typeof pos !== "number") return;
    const node = doc.nodeAt(pos);
    if (!node || node.type.name !== "details") return;
    moveSelectionOutOfContainer(view, pos, node);
  }

  /**
   * 展开折叠块时把选区移入其正文开头：顶部「折叠块」标题输入框跟随选区
   * （editor.getAttributes("details")），展开即可直接编辑标题。
   */
  private selectContent() {
    const view = this.view;
    if (!view || view.isDestroyed || !view.editable) return;
    const doc = view.state.doc;
    let pos: number | undefined;
    try {
      pos = this.getPos?.();
    } catch {
      pos = undefined;
    }
    if (typeof pos !== "number") {
      try {
        pos = view.posAtDOM(this.contentDOM, 0);
      } catch {
        return;
      }
    }
    const clamped = Math.max(0, Math.min(pos, doc.content.size));
    const $pos = doc.resolve(clamped);
    const inside =
      $pos.nodeAfter?.type.name === "details" ? $pos.pos + 1 : clamped;
    const target = Math.max(0, Math.min(inside, doc.content.size));
    view.dispatch(
      view.state.tr.setSelection(Selection.near(doc.resolve(target), 1)),
    );
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "details") return false;
    const blockId = node.attrs?.id;
    if (typeof blockId === "string" && blockId) {
      if (this.dom.getAttribute("data-block-id") !== blockId)
        this.dom.setAttribute("data-block-id", blockId);
    } else if (this.dom.hasAttribute("data-block-id"))
      this.dom.removeAttribute("data-block-id");
    const summary = summaryOf(node);
    if (this.summary.textContent !== summary)
      this.summary.textContent = summary;
    return true;
  }

  destroy() {
    // 无外部监听/资源；占位保持与 TabsNodeView 对称。
  }

  stopEvent(event: Event): boolean {
    // 标题上的事件归 NodeView；正文（contentDOM）事件必须交还 PM。
    const target = event.target;
    return target instanceof Node && this.summary.contains(target);
  }

  ignoreMutation(): boolean {
    // contentDOM 内的文本/结构变化由 PM 处理；本视图只写自有 DOM，不参与。
    return true;
  }
}
