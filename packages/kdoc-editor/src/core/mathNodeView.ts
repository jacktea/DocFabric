// LaTeX 公式节点视图（mathBlock & inlineMath）：
// - 编辑态与只读态均复用 @docfabric/kdoc-renderer 的 renderLatexToHtml（KaTeX），
//   保证编辑画布、只读预览、修订全文与读者站点视觉同源；
// - 编辑态提供内联源码输入框 + 实时 KaTeX 渲染预览 + 语法错误提示；
// - 全部交互与输入域驻留于 NodeView 自有 DOM（contenteditable=false），避免
//   ProseMirror 重绘乒乓；提交时通过 setNodeMarkup 一次写入 attrs.latex。

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  positionKdocPopover,
  renderLatexToHtml,
  resetKdocPopoverPosition,
} from "@docfabric/kdoc-renderer";

type MathAlign = "left" | "center" | "right";

function normalizeAlign(raw: unknown): MathAlign {
  return raw === "left" || raw === "center" || raw === "right" ? raw : "center";
}

function getLatexAttr(node: ProseMirrorNode): string {
  return typeof node.attrs.latex === "string" ? node.attrs.latex : "";
}

export class MathBlockNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private view: EditorView;
  private getPos: (() => number | undefined) | undefined;
  private preview: HTMLElement;
  private previewBody: HTMLElement;
  private badge: HTMLElement;
  private panel: HTMLElement;
  private textarea: HTMLTextAreaElement;
  private errorBox: HTMLElement;
  private doneBtn: HTMLButtonElement;
  private cancelBtn: HTMLButtonElement;
  private editing = false;
  private initialLatex = "";
  private draftLatex = "";

  constructor(props: {
    node: ProseMirrorNode;
    view: EditorView;
    getPos?: () => number | undefined;
  }) {
    this.node = props.node;
    this.view = props.view;
    this.getPos = props.getPos;

    this.dom = document.createElement("div");
    this.dom.className = "kdoc-math-block kdoc-math-block-editor";
    this.dom.setAttribute("contenteditable", "false");
    this.dom.setAttribute("data-node", "mathBlock");

    this.preview = document.createElement("div");
    this.preview.className = "kdoc-math-block-preview";
    this.preview.tabIndex = 0;
    this.preview.setAttribute("role", "button");

    this.badge = document.createElement("span");
    this.badge.className = "kdoc-math-edit-badge";
    this.badge.textContent = "LaTeX · 点击编辑";

    this.previewBody = document.createElement("div");
    this.previewBody.className = "kdoc-math-block-render";
    this.preview.append(this.previewBody, this.badge);

    this.panel = document.createElement("div");
    this.panel.className = "kdoc-math-source-panel";
    this.panel.hidden = true;

    const header = document.createElement("div");
    header.className = "kdoc-math-source-header";
    const title = document.createElement("span");
    title.className = "kdoc-math-source-title";
    title.textContent = "LaTeX 块级公式";
    const hint = document.createElement("span");
    hint.className = "kdoc-math-source-hint";
    hint.textContent = "Cmd/Ctrl+Enter 完成 · Esc 取消";

    const actions = document.createElement("div");
    actions.className = "kdoc-math-source-actions";
    this.cancelBtn = document.createElement("button");
    this.cancelBtn.type = "button";
    this.cancelBtn.className = "kdoc-math-btn";
    this.cancelBtn.textContent = "取消";
    this.doneBtn = document.createElement("button");
    this.doneBtn.type = "button";
    this.doneBtn.className = "kdoc-math-btn kdoc-math-btn-primary";
    this.doneBtn.textContent = "完成";
    actions.append(this.cancelBtn, this.doneBtn);
    header.append(title, hint, actions);

    this.textarea = document.createElement("textarea");
    this.textarea.className = "kdoc-math-textarea";
    this.textarea.rows = 3;
    this.textarea.spellcheck = false;
    this.textarea.setAttribute("aria-label", "LaTeX 公式源码");
    this.textarea.placeholder =
      "例如：\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}";

    this.errorBox = document.createElement("div");
    this.errorBox.className = "kdoc-math-source-error";
    this.errorBox.setAttribute("role", "alert");
    this.errorBox.hidden = true;

    this.panel.append(header, this.textarea, this.errorBox);
    this.dom.append(this.preview, this.panel);

    this.syncAttributes();
    this.renderFormula(getLatexAttr(this.node));
    this.bindEvents();

    // 通过 /公式 或 $$ 新建空公式块时自动展开编辑区并聚焦输入。
    if (this.view.editable && !getLatexAttr(this.node).trim()) {
      queueMicrotask(() => {
        if (this.dom.isConnected && this.view.editable && !this.editing) {
          this.openEditor();
        }
      });
    }
  }

  private bindEvents() {
    this.dom.addEventListener("start-edit-math", () => {
      if (this.view.editable) this.openEditor();
    });

    this.preview.addEventListener("click", (event) => {
      if (!this.view.editable) return;
      event.preventDefault();
      event.stopPropagation();
      if (!this.editing) this.openEditor();
      else this.textarea.focus();
    });

    this.preview.addEventListener("keydown", (event) => {
      if (!this.view.editable) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        this.openEditor();
      }
    });

    this.textarea.addEventListener("input", () => {
      this.draftLatex = this.textarea.value;
      this.autoResizeTextarea();
      this.renderFormula(this.draftLatex);
    });

    this.textarea.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.cancelEditor();
        return;
      }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        event.stopPropagation();
        this.commitAndClose(true);
      }
    });

    this.panel.addEventListener("focusout", (event) => {
      const next = event.relatedTarget as Node | null;
      if (next && this.panel.contains(next)) return;
      if (this.editing) {
        this.commitAndClose(false);
      }
    });

    this.cancelBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    this.cancelBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.cancelEditor();
    });

    this.doneBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    this.doneBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.commitAndClose(true);
    });
  }

  private autoResizeTextarea() {
    const lines = Math.max(
      2,
      Math.min(10, this.textarea.value.split("\n").length),
    );
    this.textarea.rows = lines;
  }

  private syncAttributes() {
    const blockId = this.node.attrs.id;
    if (typeof blockId === "string" && blockId) {
      this.dom.setAttribute("data-block-id", blockId);
    } else {
      this.dom.removeAttribute("data-block-id");
    }
    this.dom.setAttribute(
      "data-math-align",
      normalizeAlign(this.node.attrs.align),
    );
    this.dom.setAttribute("data-latex", getLatexAttr(this.node));
  }

  private renderFormula(latex: string) {
    const trimmed = latex.trim();
    if (!trimmed) {
      this.dom.removeAttribute("data-math-error");
      this.errorBox.hidden = true;
      this.errorBox.textContent = "";
      this.previewBody.innerHTML = `<span class="kdoc-math-empty">${
        this.view.editable ? "点击输入 LaTeX 公式" : "空公式"
      }</span>`;
      return;
    }
    const rendered = renderLatexToHtml(latex, { displayMode: true });
    if (rendered.ok) {
      this.dom.removeAttribute("data-math-error");
      this.errorBox.hidden = true;
      this.errorBox.textContent = "";
    } else {
      this.dom.setAttribute("data-math-error", "true");
      this.errorBox.hidden = false;
      this.errorBox.textContent = rendered.error
        ? `语法提示：${rendered.error}`
        : "LaTeX 公式语法有误";
    }
    this.previewBody.innerHTML = rendered.html;
    this.preview.setAttribute("aria-label", `LaTeX 块级公式：${latex}`);
  }

  private openEditor() {
    if (!this.view.editable) return;
    this.editing = true;
    this.initialLatex = getLatexAttr(this.node);
    this.draftLatex = this.initialLatex;
    this.textarea.value = this.draftLatex;
    this.autoResizeTextarea();
    this.panel.hidden = false;
    this.dom.classList.add("is-editing");
    this.renderFormula(this.draftLatex);
    this.textarea.focus();
    const len = this.textarea.value.length;
    this.textarea.setSelectionRange(len, len);
  }

  private cancelEditor() {
    this.editing = false;
    this.panel.hidden = true;
    this.dom.classList.remove("is-editing");
    this.draftLatex = this.initialLatex;
    this.renderFormula(this.initialLatex);
    this.view.focus();
  }

  private commitAndClose(refocusEditor: boolean) {
    const nextLatex = this.textarea.value;
    this.editing = false;
    this.panel.hidden = true;
    this.dom.classList.remove("is-editing");
    if (nextLatex !== getLatexAttr(this.node)) {
      const pos = this.resolvePos();
      if (pos !== null) {
        const tr = this.view.state.tr.setNodeMarkup(pos, undefined, {
          ...this.node.attrs,
          latex: nextLatex,
        });
        this.view.dispatch(tr);
      }
    } else {
      this.renderFormula(nextLatex);
    }
    if (refocusEditor && !this.view.isDestroyed) {
      this.view.focus();
    }
  }

  private resolvePos(): number | null {
    try {
      const pos = this.getPos?.();
      if (typeof pos === "number") return pos;
    } catch {
      return null;
    }
    return null;
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "mathBlock") return false;
    this.node = node;
    this.syncAttributes();
    if (!this.editing) {
      this.renderFormula(getLatexAttr(node));
    }
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target;
    if (!(target instanceof Node)) return false;
    return this.panel.contains(target);
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy() {
    this.editing = false;
  }
}

export class InlineMathNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private view: EditorView;
  private getPos: (() => number | undefined) | undefined;
  private renderSpan: HTMLElement;
  private popover: HTMLElement | null = null;
  private input: HTMLInputElement | null = null;
  private livePreview: HTMLElement | null = null;
  private errorLine: HTMLElement | null = null;
  private onDocPointerDown: ((e: PointerEvent) => void) | null = null;
  private onViewportChange: (() => void) | null = null;

  constructor(props: {
    node: ProseMirrorNode;
    view: EditorView;
    getPos?: () => number | undefined;
  }) {
    this.node = props.node;
    this.view = props.view;
    this.getPos = props.getPos;

    this.dom = document.createElement("span");
    this.dom.className = "kdoc-math-inline kdoc-math-inline-editor";
    this.dom.setAttribute("contenteditable", "false");
    this.dom.setAttribute("data-node", "inlineMath");
    this.dom.tabIndex = 0;
    this.dom.setAttribute("role", "button");

    this.renderSpan = document.createElement("span");
    this.renderSpan.className = "kdoc-math-inline-render";
    this.dom.append(this.renderSpan);

    this.renderNode();
    this.bindEvents();
  }

  private bindEvents() {
    this.dom.addEventListener("start-edit-math", () => {
      if (this.view.editable) this.openPopover();
    });

    this.dom.addEventListener("click", (event) => {
      if (!this.view.editable) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.popover) {
        this.input?.focus();
      } else {
        this.openPopover();
      }
    });

    this.dom.addEventListener("keydown", (event) => {
      if (!this.view.editable) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        this.openPopover();
      }
    });
  }

  private renderNode() {
    const latex = getLatexAttr(this.node);
    this.dom.setAttribute("data-latex", latex);
    this.dom.setAttribute("aria-label", `行内公式：${latex}`);
    const rendered = renderLatexToHtml(latex, { displayMode: false });
    if (rendered.ok) {
      this.dom.removeAttribute("data-math-error");
    } else {
      this.dom.setAttribute("data-math-error", "true");
    }
    this.renderSpan.innerHTML =
      rendered.html ||
      `<code class="kdoc-math-error">${latex || "$...$"}</code>`;
  }

  private updatePopoverPreview(latex: string) {
    if (!this.livePreview || !this.errorLine) return;
    if (!latex.trim()) {
      this.livePreview.innerHTML = `<span class="kdoc-math-empty">输入 LaTeX 公式</span>`;
      this.errorLine.hidden = true;
      this.errorLine.textContent = "";
      return;
    }
    const rendered = renderLatexToHtml(latex, { displayMode: false });
    this.livePreview.innerHTML = rendered.html;
    if (rendered.ok) {
      this.errorLine.hidden = true;
      this.errorLine.textContent = "";
    } else {
      this.errorLine.hidden = false;
      this.errorLine.textContent = rendered.error ?? "语法有误";
    }
  }

  private openPopover() {
    if (!this.view.editable || this.popover) return;
    const latex = getLatexAttr(this.node);

    const popover = document.createElement("div");
    popover.className = "kdoc-math-inline-popover";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "编辑行内公式");

    const label = document.createElement("label");
    label.className = "kdoc-math-inline-label";
    label.textContent = "行内 LaTeX 公式";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "kdoc-math-inline-input";
    input.value = latex;
    input.placeholder = "例如：E = mc^2";
    input.spellcheck = false;
    input.setAttribute("aria-label", "行内 LaTeX 公式");

    const preview = document.createElement("div");
    preview.className = "kdoc-math-inline-preview kdoc-body";

    const errorLine = document.createElement("div");
    errorLine.className = "kdoc-math-source-error";
    errorLine.setAttribute("role", "alert");
    errorLine.hidden = true;

    const actions = document.createElement("div");
    actions.className = "kdoc-math-inline-actions";

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "kdoc-math-btn";
    removeBtn.textContent = "删除";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "kdoc-math-btn";
    cancelBtn.textContent = "取消";

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "kdoc-math-btn kdoc-math-btn-primary";
    applyBtn.textContent = "应用";

    actions.append(removeBtn, cancelBtn, applyBtn);
    popover.append(label, input, preview, errorLine, actions);

    const host = this.dom.closest("[data-kdoc-editor]") ?? document.body;
    host.append(popover);

    this.popover = popover;
    this.input = input;
    this.livePreview = preview;
    this.errorLine = errorLine;
    this.updatePopoverPreview(latex);

    const reposition = () => {
      if (!this.popover) return;
      positionKdocPopover(this.dom, this.popover);
    };
    reposition();

    input.addEventListener("input", () => {
      this.updatePopoverPreview(input.value);
      reposition();
    });

    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.closePopover(true);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        this.commitPopover();
      }
    });

    applyBtn.addEventListener("click", (event) => {
      event.preventDefault();
      this.commitPopover();
    });

    cancelBtn.addEventListener("click", (event) => {
      event.preventDefault();
      this.closePopover(true);
    });

    removeBtn.addEventListener("click", (event) => {
      event.preventDefault();
      this.deleteNode();
    });

    this.onDocPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popover.contains(target) || this.dom.contains(target)) return;
      this.closePopover(false);
    };
    this.onViewportChange = () => reposition();

    document.addEventListener("pointerdown", this.onDocPointerDown, true);
    window.addEventListener("resize", this.onViewportChange);
    window.addEventListener("scroll", this.onViewportChange, true);

    input.focus();
    input.select();
  }

  private resolvePos(): number | null {
    try {
      const pos = this.getPos?.();
      if (typeof pos === "number") return pos;
    } catch {
      return null;
    }
    return null;
  }

  private commitPopover() {
    const nextLatex = (this.input?.value ?? "").trim();
    if (!nextLatex) {
      this.deleteNode();
      return;
    }
    const pos = this.resolvePos();
    if (pos !== null && nextLatex !== getLatexAttr(this.node)) {
      const tr = this.view.state.tr.setNodeMarkup(pos, undefined, {
        ...this.node.attrs,
        latex: nextLatex,
      });
      this.view.dispatch(tr);
    }
    this.closePopover(true);
  }

  private deleteNode() {
    const pos = this.resolvePos();
    this.closePopover(false);
    if (pos !== null && !this.view.isDestroyed) {
      const tr = this.view.state.tr.delete(pos, pos + this.node.nodeSize);
      tr.setSelection(
        TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size))),
      );
      this.view.dispatch(tr);
      this.view.focus();
    }
  }

  private closePopover(restoreFocus: boolean) {
    if (this.onDocPointerDown) {
      document.removeEventListener("pointerdown", this.onDocPointerDown, true);
      this.onDocPointerDown = null;
    }
    if (this.onViewportChange) {
      window.removeEventListener("resize", this.onViewportChange);
      window.removeEventListener("scroll", this.onViewportChange, true);
      this.onViewportChange = null;
    }
    if (this.popover) {
      resetKdocPopoverPosition(this.popover);
      this.popover.remove();
      this.popover = null;
    }
    this.input = null;
    this.livePreview = null;
    this.errorLine = null;
    if (restoreFocus && !this.view.isDestroyed) {
      this.view.focus();
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "inlineMath") return false;
    this.node = node;
    this.renderNode();
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target;
    if (!(target instanceof Node)) return false;
    return Boolean(this.popover?.contains(target));
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy() {
    this.closePopover(false);
  }
}

export function selectOrConvertInlineMath(
  state: EditorState,
):
  | { kind: "edit"; pos: number }
  | { kind: "convert"; from: number; to: number; latex: string }
  | { kind: "insert"; pos: number }
  | null {
  const inlineMathType = state.schema.nodes.inlineMath;
  if (!inlineMathType) return null;
  const { selection } = state;
  if (
    selection instanceof NodeSelection &&
    selection.node.type === inlineMathType
  ) {
    return { kind: "edit", pos: selection.from };
  }
  if (!selection.empty && selection.$from.sameParent(selection.$to)) {
    const selectedText = state.doc
      .textBetween(selection.from, selection.to, " ")
      .trim();
    if (selectedText) {
      return {
        kind: "convert",
        from: selection.from,
        to: selection.to,
        latex: selectedText,
      };
    }
  }
  return { kind: "insert", pos: selection.from };
}

export function applyInlineMathTransaction(
  state: EditorState,
  from: number,
  to: number,
  latex: string,
): Transaction | null {
  const inlineMathType = state.schema.nodes.inlineMath;
  const trimmed = latex.trim();
  if (!inlineMathType || !trimmed) return null;
  const node = inlineMathType.create({ latex: trimmed });
  const tr = state.tr.replaceRangeWith(from, to, node);
  tr.setSelection(
    TextSelection.near(
      tr.doc.resolve(Math.min(from + node.nodeSize, tr.doc.content.size)),
    ),
  );
  return tr;
}
