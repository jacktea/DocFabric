// Mermaid 流程图/图表节点视图（mermaidBlock）：
// 所见即所得：常态渲染 SVG 图形预览；点击、快捷键或空块插入后展开源码编辑面板，
// 支持实时预览（核心图走零 DOM 的 beautiful-mermaid，扩展图在浏览器按需走官方 mermaid）、
// 快速示例模板与语法校验报错。
// eslint-disable-next-line import/no-internal-modules
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
// eslint-disable-next-line import/no-internal-modules
import type { EditorView } from "@tiptap/pm/view";
import {
  detectMermaidDiagramType,
  mountSanitizedMermaidSvg,
  renderMermaidInBrowser,
  renderMermaidToHtml,
  type MermaidRenderResult,
} from "@docfabric/kdoc-renderer";
import {
  isBlockEditableInView,
  subscribeBlockPermissionSync,
} from "./blockPermission.ts";
import {
  EDITOR_VISIBILITY_SYNC_EVENT,
  isDomNodeVisibleInEditor,
} from "./domVisibility.ts";

interface NodeViewConstructorProps {
  node: ProseMirrorNode;
  view: EditorView;
  getPos: () => number | undefined;
}

export interface MermaidStarterTemplate {
  id: string;
  label: string;
  code: string;
}

export const MERMAID_STARTER_TEMPLATES: readonly MermaidStarterTemplate[] = [
  {
    id: "flowchart",
    label: "流程图",
    code: [
      "flowchart LR",
      "  A[提交草稿] --> B{审核通过?}",
      "  B -->|是| C[发布上线]",
      "  B -->|否| D[退回修改]",
    ].join("\n"),
  },
  {
    id: "sequence",
    label: "时序图",
    code: [
      "sequenceDiagram",
      "  participant U as 作者",
      "  participant S as 服务端",
      "  U->>S: 提交修订 Revision",
      "  S-->>U: 返回审核状态",
    ].join("\n"),
  },
  {
    id: "state",
    label: "状态图",
    code: [
      "stateDiagram-v2",
      "  [*] --> Draft",
      "  Draft --> InReview: 提审",
      "  InReview --> Approved: 通过",
      "  Approved --> [*]",
    ].join("\n"),
  },
  {
    id: "class",
    label: "类图",
    code: [
      "classDiagram",
      "  class Document {",
      "    +String id",
      "    +String title",
      "    +publish()",
      "  }",
      "  class Revision {",
      "    +Number version",
      "  }",
      '  Document "1" --> "*" Revision : contains',
    ].join("\n"),
  },
  {
    id: "er",
    label: "ER 图",
    code: [
      "erDiagram",
      "  SPACE ||--o{ DOCUMENT : contains",
      "  DOCUMENT ||--o{ REVISION : snapshots",
    ].join("\n"),
  },
  {
    id: "gantt",
    label: "甘特图",
    code: [
      "gantt",
      "  title 版本发布计划",
      "  dateFormat  YYYY-MM-DD",
      "  设计评审 :a1, 2026-01-01, 3d",
      "  开发联调 :after a1, 5d",
    ].join("\n"),
  },
];

function getCodeAttr(node: ProseMirrorNode): string {
  const raw = node.attrs?.code;
  return typeof raw === "string" ? raw : "";
}

function getAlignAttr(node: ProseMirrorNode): "left" | "center" | "right" {
  const raw = node.attrs?.align;
  return raw === "left" || raw === "right" ? raw : "center";
}

function isDarkContext(el: Element): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.getAttribute("data-mode") === "dark") {
    return true;
  }
  return Boolean(el.closest('[data-mode="dark"], .dark'));
}

export class MermaidBlockNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private view: EditorView;
  private getPos: () => number | undefined;
  private preview: HTMLElement;
  private previewHost: HTMLElement;
  private panel: HTMLElement;
  private typeBadge: HTMLElement;
  private textarea: HTMLTextAreaElement;
  private errorBanner: HTMLElement;
  private editing = false;
  private initialCode = "";
  private draftCode = "";
  private renderGeneration = 0;
  private destroyed = false;
  private onVisibilitySync: (() => void) | null = null;

  constructor(props: NodeViewConstructorProps) {
    this.node = props.node;
    this.view = props.view;
    this.getPos = props.getPos;

    this.dom = document.createElement("div");
    this.dom.className = "kdoc-mermaid-block kdoc-mermaid-block-editor";
    this.dom.setAttribute("contenteditable", "false");
    this.dom.setAttribute("data-node", "mermaidBlock");

    this.preview = document.createElement("div");
    this.preview.className = "kdoc-mermaid-preview";
    this.preview.setAttribute("role", "button");
    this.preview.setAttribute("tabindex", "0");
    this.preview.setAttribute("aria-label", "Mermaid 图表（点击编辑源码）");
    this.preview.title = "点击编辑 Mermaid 图表";

    this.previewHost = document.createElement("div");
    this.previewHost.className = "kdoc-mermaid-render";
    this.preview.appendChild(this.previewHost);

    this.panel = document.createElement("div");
    this.panel.className = "kdoc-mermaid-editor-panel";
    this.panel.hidden = true;

    const header = document.createElement("div");
    header.className = "kdoc-mermaid-editor-header";

    this.typeBadge = document.createElement("span");
    this.typeBadge.className = "kdoc-mermaid-type-badge";
    this.typeBadge.textContent = "Mermaid 图表";

    const templateGroup = document.createElement("div");
    templateGroup.className = "kdoc-mermaid-templates";
    templateGroup.setAttribute("role", "group");
    templateGroup.setAttribute("aria-label", "快速插入图表模板");
    for (const tpl of MERMAID_STARTER_TEMPLATES) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "kdoc-mermaid-chip";
      chip.textContent = tpl.label;
      chip.title = `填入${tpl.label}示例`;
      chip.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      chip.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.applyTemplate(tpl.code);
      });
      templateGroup.appendChild(chip);
    }
    header.append(this.typeBadge, templateGroup);

    this.textarea = document.createElement("textarea");
    this.textarea.className = "kdoc-mermaid-source-input";
    this.textarea.rows = 4;
    this.textarea.setAttribute("aria-label", "Mermaid 图表源码");
    this.textarea.setAttribute("spellcheck", "false");
    this.textarea.placeholder = [
      "输入 Mermaid 源码，例如：",
      "flowchart LR",
      "  A[开始] --> B[处理] --> C[完成]",
    ].join("\n");

    this.errorBanner = document.createElement("div");
    this.errorBanner.className = "kdoc-mermaid-error-banner";
    this.errorBanner.setAttribute("role", "alert");
    this.errorBanner.hidden = true;

    const footer = document.createElement("div");
    footer.className = "kdoc-mermaid-editor-footer";

    const hint = document.createElement("span");
    hint.className = "kdoc-mermaid-editor-hint";
    hint.textContent =
      "Enter 换行 · Tab 缩进 · Cmd/Ctrl+Enter 或点击外部完成 · Esc 取消";

    const actions = document.createElement("div");
    actions.className = "kdoc-mermaid-editor-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "kdoc-mermaid-btn kdoc-mermaid-btn-cancel";
    cancelBtn.textContent = "取消";
    cancelBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });

    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.className = "kdoc-mermaid-btn kdoc-mermaid-btn-done";
    doneBtn.textContent = "完成";
    doneBtn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });

    actions.append(cancelBtn, doneBtn);
    footer.append(hint, actions);
    this.panel.append(header, this.textarea, this.errorBanner, footer);
    this.dom.append(this.preview, this.panel);

    this.syncAttributes();
    this.renderDiagram(getCodeAttr(this.node));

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

    this.preview.addEventListener("click", (event) => {
      if (!this.canEdit()) return;
      event.preventDefault();
      event.stopPropagation();
      if (!this.editing) {
        this.openEditor();
      }
    });

    this.preview.addEventListener("keydown", (event) => {
      if (!this.canEdit()) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        this.openEditor();
      }
    });

    this.dom.addEventListener("start-edit-mermaid", () => {
      if (!this.canEdit()) return;
      if (!this.editing) {
        this.openEditor();
      } else {
        this.textarea.focus();
      }
    });

    this.textarea.addEventListener("input", () => {
      this.draftCode = this.textarea.value;
      this.autoResizeTextarea();
      this.renderDiagram(this.draftCode);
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
        return;
      }
      if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        const start = this.textarea.selectionStart ?? 0;
        const end = this.textarea.selectionEnd ?? 0;
        const val = this.textarea.value;
        this.textarea.value = `${val.slice(0, start)}  ${val.slice(end)}`;
        this.textarea.setSelectionRange(start + 2, start + 2);
        this.draftCode = this.textarea.value;
        this.autoResizeTextarea();
        this.renderDiagram(this.draftCode);
      }
    });

    cancelBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.cancelEditor();
    });

    doneBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.commitAndClose(true);
    });

    this.panel.addEventListener("focusout", (event) => {
      if (!this.editing) return;
      const related = event.relatedTarget as Node | null;
      if (related && this.dom.contains(related)) return;
      this.commitAndClose(false);
    });

    if (!getCodeAttr(this.node).trim() && this.canEdit()) {
      queueMicrotask(() => {
        if (this.destroyed || !this.canEdit()) return;
        if (!getCodeAttr(this.node).trim() && !this.editing) {
          this.openEditor();
        }
      });
    }
    this.unsubscribePerm = subscribeBlockPermissionSync(this.view, () => {
      if (!this.canEdit() && this.editing) {
        this.commitAndClose(false);
      }
    });
  }

  private unsubscribePerm: () => void = () => {};

  private canEdit(): boolean {
    return isBlockEditableInView(this.view, this.getPos);
  }

  private syncAttributes() {
    const code = getCodeAttr(this.node);
    const align = getAlignAttr(this.node);
    const blockId =
      typeof this.node.attrs?.id === "string" ? this.node.attrs.id : "";
    if (blockId) {
      this.dom.setAttribute("data-block-id", blockId);
    } else {
      this.dom.removeAttribute("data-block-id");
    }
    this.dom.setAttribute("data-mermaid-align", align);
    this.dom.setAttribute("data-mermaid-code", code);
    this.dom.dataset.empty = code.trim() ? "false" : "true";
  }

  private applyRenderResult(code: string, result: MermaidRenderResult) {
    this.typeBadge.textContent = result.diagramType.labelZh;
    if (!code.trim()) {
      const empty = document.createElement("span");
      empty.className = "kdoc-mermaid-empty";
      empty.textContent = "点击输入 Mermaid 图表源码…";
      this.previewHost.replaceChildren(empty);
      this.dom.removeAttribute("data-mermaid-error");
      this.dom.removeAttribute("data-mermaid-pending");
      this.errorBanner.hidden = true;
      this.errorBanner.textContent = "";
      return;
    }

    if (
      result.ok &&
      result.svg &&
      mountSanitizedMermaidSvg(this.previewHost, result.svg)
    ) {
      this.dom.removeAttribute("data-mermaid-error");
      this.dom.removeAttribute("data-mermaid-pending");
      this.errorBanner.hidden = true;
      this.errorBanner.textContent = "";
      return;
    }

    if (result.pendingBrowser) {
      this.dom.setAttribute("data-mermaid-pending", "true");
      this.dom.removeAttribute("data-mermaid-error");
      const wrapper = document.createElement("div");
      wrapper.className = "kdoc-mermaid-pending-placeholder";
      const pill = document.createElement("span");
      pill.className = "kdoc-mermaid-type-pill";
      pill.textContent = result.diagramType.labelZh;
      const pre = document.createElement("pre");
      pre.className = "kdoc-mermaid-fallback-code";
      const codeEl = document.createElement("code");
      codeEl.textContent = code;
      pre.appendChild(codeEl);
      wrapper.append(pill, pre);
      this.previewHost.replaceChildren(wrapper);
      if (result.error) {
        this.errorBanner.textContent = `语法提示：${result.error}`;
        this.errorBanner.hidden = false;
      } else {
        this.errorBanner.hidden = true;
        this.errorBanner.textContent = "";
      }
      return;
    }

    this.dom.setAttribute("data-mermaid-error", "true");
    this.dom.removeAttribute("data-mermaid-pending");
    const pre = document.createElement("pre");
    pre.className = "kdoc-mermaid-fallback-code";
    const codeEl = document.createElement("code");
    codeEl.textContent = code;
    pre.appendChild(codeEl);
    this.previewHost.replaceChildren(pre);
    const msg = result.error || "Mermaid 语法解析失败，请检查源码。";
    this.errorBanner.textContent = `语法提示：${msg}`;
    this.errorBanner.hidden = false;
  }

  private renderDiagram(code: string) {
    this.renderGeneration += 1;
    const gen = this.renderGeneration;
    const sync = renderMermaidToHtml(code);
    this.applyRenderResult(code, sync);

    if (sync.pendingBrowser && code.trim() && typeof document !== "undefined") {
      void renderMermaidInBrowser(code, {
        dark: isDarkContext(this.dom),
      }).then((asyncRes) => {
        if (this.destroyed || gen !== this.renderGeneration) return;
        this.applyRenderResult(code, asyncRes);
      });
    }
  }

  private applyTemplate(code: string) {
    this.textarea.value = code;
    this.draftCode = code;
    this.autoResizeTextarea();
    this.renderDiagram(code);
    this.textarea.focus();
    const len = this.textarea.value.length;
    this.textarea.setSelectionRange(len, len);
  }

  private autoResizeTextarea() {
    this.textarea.style.height = "auto";
    const lines = Math.max(4, this.textarea.value.split("\n").length);
    const nextHeight = Math.min(360, Math.max(96, lines * 20 + 20));
    this.textarea.style.height = `${nextHeight}px`;
  }

  private openEditor() {
    if (!this.canEdit()) return;
    this.editing = true;
    this.initialCode = getCodeAttr(this.node);
    this.draftCode = this.initialCode;
    this.textarea.value = this.draftCode;
    this.autoResizeTextarea();
    this.panel.hidden = false;
    this.dom.classList.add("is-editing");
    this.renderDiagram(this.draftCode);
    this.textarea.focus();
    const len = this.textarea.value.length;
    this.textarea.setSelectionRange(len, len);
  }

  private cancelEditor() {
    this.editing = false;
    this.panel.hidden = true;
    this.dom.classList.remove("is-editing");
    this.draftCode = this.initialCode;
    this.renderDiagram(this.initialCode);
    this.view.focus();
  }

  private commitAndClose(refocusEditor: boolean) {
    const nextCode = this.textarea.value;
    this.editing = false;
    this.panel.hidden = true;
    this.dom.classList.remove("is-editing");
    if (nextCode !== getCodeAttr(this.node)) {
      const pos = this.resolvePos();
      if (pos !== null) {
        const tr = this.view.state.tr.setNodeMarkup(pos, undefined, {
          ...this.node.attrs,
          code: nextCode,
        });
        this.view.dispatch(tr);
      }
    } else {
      this.renderDiagram(nextCode);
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
    if (node.type.name !== "mermaidBlock") return false;
    this.node = node;
    this.syncAttributes();
    if (!this.editing) {
      this.renderDiagram(getCodeAttr(node));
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
    this.destroyed = true;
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

export { detectMermaidDiagramType };
