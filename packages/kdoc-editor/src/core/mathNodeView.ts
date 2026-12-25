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
import {
  EDITOR_VISIBILITY_SYNC_EVENT,
  isDomNodeVisibleInEditor,
} from "./domVisibility.ts";
import {
  canEditBlockAt,
  isBlockEditableInView,
  subscribeBlockPermissionSync,
} from "./blockPermission.ts";
import { isEventInsideNode, resolvePortalContainer } from "./domRoot.ts";
import { shortId } from "./shortId.ts";

const defaultBlockId = () => `b_${shortId()}`;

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
  private onVisibilitySync: (() => void) | null = null;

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
    this.preview.setAttribute("aria-roledescription", "LaTeX 块级公式");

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

    if (
      this.view?.dom &&
      typeof this.view.dom.addEventListener === "function"
    ) {
      this.onVisibilitySync = () => {
        if (
          this.editing &&
          this.view.dom.isConnected &&
          !isDomNodeVisibleInEditor(this.dom, this.view.dom)
        ) {
          this.commitAndClose(false);
        }
      };
      this.view.dom.addEventListener(
        EDITOR_VISIBILITY_SYNC_EVENT,
        this.onVisibilitySync,
      );
    }

    // 通过 /公式 或 $$ 新建空公式块时自动展开编辑区并聚焦输入。
    if (this.canEdit() && !getLatexAttr(this.node).trim()) {
      queueMicrotask(() => {
        if (this.dom.isConnected && this.canEdit() && !this.editing) {
          this.openEditor();
        }
      });
    }
    this.unsubscribePerm = subscribeBlockPermissionSync(this.view, () => {
      if (!this.canEdit() && this.editing) {
        this.commitAndClose(false);
      }
      this.renderFormula(getLatexAttr(this.node));
    });
  }

  private unsubscribePerm: () => void = () => {};

  private canEdit(): boolean {
    return isBlockEditableInView(this.view, this.getPos);
  }

  private bindEvents() {
    this.dom.addEventListener("start-edit-math", () => {
      if (this.canEdit()) this.openEditor();
    });

    this.preview.addEventListener("click", (event) => {
      if (!this.canEdit()) return;
      event.preventDefault();
      event.stopPropagation();
      if (!this.editing) this.openEditor();
      else this.textarea.focus();
    });

    this.preview.addEventListener("keydown", (event) => {
      if (!this.canEdit()) return;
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
    if (this.canEdit()) {
      this.preview.tabIndex = 0;
      this.preview.setAttribute("role", "button");
    } else {
      this.preview.removeAttribute("tabindex");
      this.preview.removeAttribute("role");
    }
  }

  private renderFormula(latex: string) {
    const trimmed = latex.trim();
    if (!trimmed) {
      this.dom.removeAttribute("data-math-error");
      this.errorBox.hidden = true;
      this.errorBox.textContent = "";
      this.previewBody.innerHTML = `<span class="kdoc-math-empty">${
        this.canEdit() ? "点击输入 LaTeX 公式" : "空公式"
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
    this.preview.setAttribute(
      "title",
      trimmed ? `LaTeX 块级公式：${latex}` : "点击输入 LaTeX 块级公式",
    );
  }

  private openEditor() {
    if (!this.canEdit()) return;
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
    this.unsubscribePerm();
    this.editing = false;
    if (
      this.onVisibilitySync &&
      this.view?.dom &&
      typeof this.view.dom.removeEventListener === "function"
    ) {
      this.view.dom.removeEventListener(
        EDITOR_VISIBILITY_SYNC_EVENT,
        this.onVisibilitySync,
      );
      this.onVisibilitySync = null;
    }
  }
}

interface InlineMathPopoverOptions {
  host: HTMLElement;
  theme?: string | null;
  isolateTheme?: boolean;
  marker: () => HTMLElement;
  initialLatex: string;
  title?: string;
  commitLabel?: string;
  allowEmptyDelete?: boolean;
  onCommit: (latex: string) => void;
  onDelete?: () => void;
  onToBlock?: () => void;
  onClose?: (restoreFocus: boolean) => void;
}

interface MountedInlineMathPopover {
  element: HTMLElement;
  input: HTMLInputElement;
  close: (restoreFocus: boolean) => void;
}

function mountInlineMathPopover(
  options: InlineMathPopoverOptions,
): MountedInlineMathPopover {
  const popover = document.createElement("div");
  popover.className = "kdoc-math-inline-popover";
  popover.setAttribute("data-kdoc-editor-portal", "");
  if (options.theme) {
    popover.setAttribute("data-kdoc-editor-theme", options.theme);
  }
  if (options.isolateTheme) {
    popover.setAttribute("data-kdoc-editor-isolate-theme", "");
  }
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", options.title ?? "编辑行内公式");

  const header = document.createElement("div");
  header.className = "kdoc-math-inline-header";

  const label = document.createElement("label");
  label.className = "kdoc-math-inline-label";
  label.textContent = options.title ?? "行内 LaTeX 公式";

  const hint = document.createElement("span");
  hint.className = "kdoc-math-inline-hint";
  hint.textContent = "Enter 确认 · Esc 取消 · $...$ 快捷输入";
  header.append(label, hint);

  const input = document.createElement("input");
  input.type = "text";
  input.className = "kdoc-math-inline-input";
  input.value = options.initialLatex;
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

  if (options.onDelete) {
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "kdoc-math-btn";
    removeBtn.textContent = "删除";
    removeBtn.addEventListener("click", (event) => {
      event.preventDefault();
      options.onDelete?.();
    });
    actions.append(removeBtn);
  }

  if (options.onToBlock) {
    const toBlockBtn = document.createElement("button");
    toBlockBtn.type = "button";
    toBlockBtn.className = "kdoc-math-btn";
    toBlockBtn.textContent = "转为块级";
    toBlockBtn.addEventListener("click", (event) => {
      event.preventDefault();
      options.onToBlock?.();
    });
    actions.append(toBlockBtn);
  }

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "kdoc-math-btn";
  cancelBtn.textContent = "取消";

  const applyBtn = document.createElement("button");
  applyBtn.type = "button";
  applyBtn.className = "kdoc-math-btn kdoc-math-btn-primary";
  applyBtn.textContent = options.commitLabel ?? "应用";

  actions.append(cancelBtn, applyBtn);
  popover.append(header, input, preview, errorLine, actions);
  options.host.append(popover);

  const updatePreview = (latex: string) => {
    if (!latex.trim()) {
      preview.innerHTML = `<span class="kdoc-math-empty">输入 LaTeX 公式</span>`;
      errorLine.hidden = true;
      errorLine.textContent = "";
      return;
    }
    const rendered = renderLatexToHtml(latex, { displayMode: false });
    preview.innerHTML = rendered.html;
    if (rendered.ok) {
      errorLine.hidden = true;
      errorLine.textContent = "";
    } else {
      errorLine.hidden = false;
      errorLine.textContent = rendered.error ?? "语法有误";
    }
  };

  let closed = false;
  const reposition = () => {
    if (closed) return;
    positionKdocPopover(popover, options.marker());
  };

  const onDocPointerDown = (event: PointerEvent) => {
    const marker = options.marker();
    if (
      isEventInsideNode(event, popover) ||
      (marker instanceof Node && isEventInsideNode(event, marker))
    ) {
      return;
    }
    close(false);
  };

  const close = (restoreFocus: boolean) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", onDocPointerDown, true);
    window.removeEventListener("resize", reposition);
    window.removeEventListener("scroll", reposition, true);
    resetKdocPopoverPosition(popover);
    popover.remove();
    options.onClose?.(restoreFocus);
  };

  const submit = () => {
    const nextLatex = input.value.trim();
    if (!nextLatex) {
      if (options.allowEmptyDelete && options.onDelete) {
        options.onDelete();
        return;
      }
      errorLine.hidden = false;
      errorLine.textContent = "请输入 LaTeX 公式";
      input.focus();
      return;
    }
    options.onCommit(nextLatex);
  };

  updatePreview(options.initialLatex);
  reposition();

  input.addEventListener("input", () => {
    updatePreview(input.value);
    reposition();
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      submit();
    }
  });

  applyBtn.addEventListener("click", (event) => {
    event.preventDefault();
    submit();
  });

  cancelBtn.addEventListener("click", (event) => {
    event.preventDefault();
    close(true);
  });

  document.addEventListener("pointerdown", onDocPointerDown, true);
  window.addEventListener("resize", reposition);
  window.addEventListener("scroll", reposition, true);

  input.focus();
  input.select();

  return { element: popover, input, close };
}

export class InlineMathNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private view: EditorView;
  private getPos: (() => number | undefined) | undefined;
  private renderSpan: HTMLElement;
  private mountedPopover: MountedInlineMathPopover | null = null;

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
    this.dom.setAttribute("aria-roledescription", "行内公式");

    this.renderSpan = document.createElement("span");
    this.renderSpan.className = "kdoc-math-inline-render";
    this.dom.append(this.renderSpan);

    this.renderNode();
    this.bindEvents();
    this.unsubscribePerm = subscribeBlockPermissionSync(this.view, () => {
      if (!this.canEdit() && this.mountedPopover) {
        this.closePopover(false);
      }
      this.renderNode();
    });
  }

  private unsubscribePerm: () => void = () => {};

  private canEdit(): boolean {
    return isBlockEditableInView(this.view, this.getPos);
  }

  private bindEvents() {
    this.dom.addEventListener("start-edit-math", () => {
      if (this.canEdit()) this.openPopover();
    });

    this.dom.addEventListener("click", (event) => {
      if (!this.canEdit()) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.mountedPopover) {
        this.mountedPopover.input.focus();
      } else {
        this.openPopover();
      }
    });

    this.dom.addEventListener("keydown", (event) => {
      if (!this.canEdit()) return;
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
    this.dom.setAttribute("title", `行内公式：${latex}`);
    if (this.canEdit()) {
      this.dom.tabIndex = 0;
      this.dom.setAttribute("role", "button");
    } else {
      this.dom.removeAttribute("tabindex");
      this.dom.removeAttribute("role");
    }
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

  private openPopover() {
    if (!this.canEdit() || this.mountedPopover) return;
    const latex = getLatexAttr(this.node);
    const host = resolvePortalContainer(this.dom) ?? document.body;
    const theme =
      this.dom
        .closest<HTMLElement>("[data-kdoc-editor-theme]")
        ?.getAttribute("data-kdoc-editor-theme") ?? null;
    const isolateTheme = Boolean(
      this.dom.closest("[data-kdoc-editor-isolate-theme]"),
    );
    const pos = this.resolvePos();
    const canConvertToBlock =
      pos !== null &&
      convertInlineMathToBlockTransaction(this.view.state, pos) !== null;

    this.mountedPopover = mountInlineMathPopover({
      host,
      theme,
      isolateTheme,
      marker: () => this.dom,
      initialLatex: latex,
      title: "行内 LaTeX 公式",
      commitLabel: "应用",
      allowEmptyDelete: true,
      onCommit: (nextLatex) => this.commitPopover(nextLatex),
      onDelete: () => this.deleteNode(),
      onToBlock: canConvertToBlock ? () => this.convertToBlock() : undefined,
      onClose: (restoreFocus) => {
        this.mountedPopover = null;
        if (restoreFocus && !this.view.isDestroyed) {
          this.view.focus();
        }
      },
    });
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

  private commitPopover(nextLatex: string) {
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

  private convertToBlock() {
    const pos = this.resolvePos();
    const pendingInput = this.mountedPopover?.input.value.trim() ?? "";
    this.closePopover(false);
    if (pos === null || this.view.isDestroyed) return;
    let state = this.view.state;
    if (pendingInput && pendingInput !== getLatexAttr(this.node)) {
      const updateTr = state.tr.setNodeMarkup(pos, undefined, {
        ...this.node.attrs,
        latex: pendingInput,
      });
      this.view.dispatch(updateTr);
      state = this.view.state;
    }
    const tr = convertInlineMathToBlockTransaction(state, pos);
    if (tr) {
      this.view.dispatch(tr.scrollIntoView());
      this.view.focus();
    }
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
    this.mountedPopover?.close(restoreFocus);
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
    return Boolean(this.mountedPopover?.element.contains(target));
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy() {
    this.unsubscribePerm();
    this.closePopover(false);
  }
}

export function openInlineMathCreationPopover(
  view: EditorView,
  options: {
    from: number;
    to: number;
    initialLatex?: string;
    host?: HTMLElement | null;
    onClose?: () => void;
  },
): () => void {
  if (
    !view.editable ||
    view.isDestroyed ||
    !canEditBlockAt(view.state, options.from)
  )
    return () => {};
  const host =
    options.host ?? resolvePortalContainer(view.dom) ?? document.body;
  const theme =
    view.dom
      .closest<HTMLElement>("[data-kdoc-editor-theme]")
      ?.getAttribute("data-kdoc-editor-theme") ?? null;
  const isolateTheme = Boolean(
    view.dom.closest("[data-kdoc-editor-isolate-theme]"),
  );

  const makeRect = (
    left: number,
    top: number,
    width: number,
    height: number,
  ): DOMRect =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({ left, top, width, height }),
    }) as DOMRect;

  const virtualMarker = (): HTMLElement => {
    let rect: DOMRect;
    try {
      const coords = view.coordsAtPos(options.from);
      rect = makeRect(
        coords.left,
        coords.top,
        Math.max(2, coords.right - coords.left),
        Math.max(16, coords.bottom - coords.top),
      );
    } catch {
      rect = makeRect(80, 80, 2, 20);
    }
    return { getBoundingClientRect: () => rect } as unknown as HTMLElement;
  };

  let handle: MountedInlineMathPopover | null = null;
  handle = mountInlineMathPopover({
    host,
    theme,
    isolateTheme,
    marker: virtualMarker,
    initialLatex: options.initialLatex ?? "",
    title: "插入行内 LaTeX 公式",
    commitLabel: "插入",
    allowEmptyDelete: false,
    onCommit: (latex) => {
      handle?.close(false);
      if (view.isDestroyed) return;
      const tr = applyInlineMathTransaction(
        view.state,
        options.from,
        options.to,
        latex,
      );
      if (tr) {
        view.dispatch(tr.scrollIntoView());
      }
      view.focus();
    },
    onClose: (restoreFocus) => {
      handle = null;
      options.onClose?.();
      if (restoreFocus && !view.isDestroyed) {
        view.focus();
      }
    },
  });

  return () => handle?.close(false);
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

export function convertInlineMathToBlockTransaction(
  state: EditorState,
  pos: number,
  generateId: () => string = defaultBlockId,
): Transaction | null {
  const inlineMathType = state.schema.nodes.inlineMath;
  const mathBlockType = state.schema.nodes.mathBlock;
  if (!inlineMathType || !mathBlockType) return null;
  const node = state.doc.nodeAt(pos);
  if (!node || node.type !== inlineMathType) return null;
  const latex = getLatexAttr(node).trim();
  if (!latex) return null;

  const $pos = state.doc.resolve(pos);
  if ($pos.depth < 1) return null;
  const parent = $pos.parent;
  const parentPos = $pos.before($pos.depth);
  const grandParent = $pos.node($pos.depth - 1);
  const parentIndex = $pos.index($pos.depth - 1);

  let onlyThisFormula = parent.type.name === "paragraph";
  if (onlyThisFormula) {
    parent.forEach((child, offset) => {
      const childPos = parentPos + 1 + offset;
      if (childPos === pos) return;
      if (child.isText && !(child.text ?? "").trim()) return;
      onlyThisFormula = false;
    });
  }

  const blockId =
    onlyThisFormula && typeof parent.attrs?.id === "string" && parent.attrs.id
      ? parent.attrs.id
      : generateId();
  const blockNode = mathBlockType.create({ id: blockId, latex });
  const tr = state.tr;

  if (
    onlyThisFormula &&
    grandParent.canReplaceWith(parentIndex, parentIndex + 1, mathBlockType)
  ) {
    tr.replaceWith(parentPos, parentPos + parent.nodeSize, blockNode);
    tr.setSelection(NodeSelection.create(tr.doc, parentPos));
    return tr;
  }

  if (
    !grandParent.canReplaceWith(parentIndex + 1, parentIndex + 1, mathBlockType)
  ) {
    return null;
  }
  const afterParentPos = parentPos + parent.nodeSize;
  tr.insert(afterParentPos, blockNode);
  tr.delete(pos, pos + node.nodeSize);
  const nextBlockPos = afterParentPos - node.nodeSize;
  tr.setSelection(NodeSelection.create(tr.doc, nextBlockPos));
  return tr;
}

export function convertMathBlockToInlineTransaction(
  state: EditorState,
  pos: number,
  generateId: () => string = defaultBlockId,
): Transaction | null {
  const mathBlockType = state.schema.nodes.mathBlock;
  const inlineMathType = state.schema.nodes.inlineMath;
  const paragraphType = state.schema.nodes.paragraph;
  if (!mathBlockType || !inlineMathType || !paragraphType) return null;
  const node = state.doc.nodeAt(pos);
  if (!node || node.type !== mathBlockType) return null;
  const latex = getLatexAttr(node).trim();
  if (!latex) return null;

  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;
  const index = $pos.index($pos.depth);
  if (!parent.canReplaceWith(index, index + 1, paragraphType)) return null;

  const blockId =
    typeof node.attrs?.id === "string" && node.attrs.id
      ? node.attrs.id
      : generateId();
  const inlineNode = inlineMathType.create({ latex });
  const para = paragraphType.create({ id: blockId }, [inlineNode]);
  const tr = state.tr.replaceWith(pos, pos + node.nodeSize, para);
  tr.setSelection(TextSelection.create(tr.doc, pos + 1 + inlineNode.nodeSize));
  return tr;
}
