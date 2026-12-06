// CodeBlock 节点视图（codeBlock）：
// 1. 顶部工具条（kdoc-code-bar）：左侧支持搜索主流语言或输入任意语言名（无对应高亮器自动回退纯文本）；
//    右侧提供纯图标的「自动换行」切换按钮与「复制代码」按钮（复制后图标切换为对勾）。
// 2. 正文区仍由 ProseMirror contentDOM 接管，配合 codeHighlightPlugin 实时渲染语法高亮，
//    保留原生光标、IME、撤销重做与选区复制粘贴体验。
// eslint-disable-next-line import/no-internal-modules
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
// eslint-disable-next-line import/no-internal-modules
import { TextSelection } from "@tiptap/pm/state";
// eslint-disable-next-line import/no-internal-modules
import type { EditorView, NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import {
  CODE_CHECK_ICON_SVG,
  CODE_COPY_ICON_SVG,
  CODE_WRAP_ICON_SVG,
  SUPPORTED_CODE_LANGUAGES,
  normalizeCodeLanguage,
} from "@docfabric/kdoc-renderer";
import {
  EDITOR_VISIBILITY_SYNC_EVENT,
  isDomNodeVisibleInEditor,
} from "./domVisibility.ts";

interface NodeViewConstructorProps {
  node: ProseMirrorNode;
  view: EditorView;
  getPos: () => number | undefined;
  onRequestBlockAnnotation?: (blockId: string) => void;
}

const CODE_ANNOTATE_ICON_SVG =
  '<svg data-icon="comment" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4H5a2 2 0 0 0-2 2v14l4-4h12a2 2 0 0 0 2-2v-2"/><path d="M18 3v6"/><path d="M15 6h6"/><path d="M7 8h6"/><path d="M7 12h4"/></svg>';

interface LanguageSuggestion {
  id: string;
  label: string;
  aliases?: readonly string[];
}

const LANGUAGE_SUGGESTIONS: readonly LanguageSuggestion[] = [
  ...SUPPORTED_CODE_LANGUAGES,
  { id: "mermaid", label: "Mermaid 图表" },
];

const PLAIN_INPUT_NAMES = new Set([
  "",
  "text",
  "txt",
  "plain",
  "plaintext",
  "none",
  "纯文本",
  "代码",
]);

export function sanitizeCodeLanguageInput(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || PLAIN_INPUT_NAMES.has(trimmed.toLowerCase())) {
    return undefined;
  }
  const cleaned = trimmed
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9_+.#-]/g, "")
    .slice(0, 64);
  if (!cleaned || PLAIN_INPUT_NAMES.has(cleaned.toLowerCase())) {
    return undefined;
  }
  return cleaned;
}

function copyViaFallback(text: string): boolean {
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  textarea.remove();
  return ok;
}

async function copyCodeText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return copyViaFallback(text);
    }
  }
  return copyViaFallback(text);
}

export class CodeBlockNodeView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private node: ProseMirrorNode;
  private view: EditorView;
  private getPos: () => number | undefined;
  private bar: HTMLElement;
  private langControlWrap: HTMLElement;
  private langInput: HTMLInputElement | null = null;
  private langBadge: HTMLElement | null = null;
  private langMenu: HTMLElement | null = null;
  private mermaidConvertBtn: HTMLButtonElement | null = null;
  private wrapBtn: HTMLButtonElement;
  private copyBtn: HTMLButtonElement;
  private onRequestBlockAnnotation?: (blockId: string) => void;
  private localWrap: boolean;
  private menuOpen = false;
  private suppressBlurCommit = false;
  private activeOptionIndex = -1;
  private filteredOptions: LanguageSuggestion[] = [];
  private copyTimer: number | null = null;
  private blurTimer: number | null = null;
  private onDocPointerDown: ((e: PointerEvent) => void) | null = null;
  private onVisibilitySync: (() => void) | null = null;

  constructor({
    node,
    view,
    getPos,
    onRequestBlockAnnotation,
  }: NodeViewConstructorProps) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.onRequestBlockAnnotation = onRequestBlockAnnotation;
    this.localWrap = node.attrs.wrap === true;

    const figure = document.createElement("figure");
    figure.className = "kdoc-code";
    this.dom = figure;

    const bar = document.createElement("figcaption");
    bar.className = "kdoc-code-bar";
    bar.contentEditable = "false";
    this.bar = bar;

    const langWrap = document.createElement("div");
    langWrap.className = "kdoc-code-lang-control";
    this.langControlWrap = langWrap;

    const actions = document.createElement("div");
    actions.className = "kdoc-code-actions";

    const wrapBtn = document.createElement("button");
    wrapBtn.type = "button";
    wrapBtn.className = "kdoc-code-btn kdoc-wrap";
    wrapBtn.setAttribute("data-wrap-code", "");
    wrapBtn.innerHTML = CODE_WRAP_ICON_SVG;
    wrapBtn.addEventListener("mousedown", (e) => e.preventDefault());
    wrapBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggleWrap();
    });
    this.wrapBtn = wrapBtn;

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "kdoc-code-btn kdoc-copy";
    copyBtn.setAttribute("data-copy-code", "");
    copyBtn.setAttribute("aria-label", "复制代码");
    copyBtn.title = "复制代码";
    copyBtn.innerHTML = `${CODE_COPY_ICON_SVG}${CODE_CHECK_ICON_SVG}`;
    copyBtn.addEventListener("mousedown", (e) => e.preventDefault());
    copyBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.handleCopy();
    });
    this.copyBtn = copyBtn;

    if (onRequestBlockAnnotation) {
      const annotateBtn = document.createElement("button");
      annotateBtn.type = "button";
      annotateBtn.className = "kdoc-code-btn kdoc-annotate";
      annotateBtn.setAttribute("data-annotate-code", "");
      annotateBtn.setAttribute("aria-label", "添加批注");
      annotateBtn.title = "对该代码块添加整块批注";
      annotateBtn.innerHTML = CODE_ANNOTATE_ICON_SVG;
      annotateBtn.addEventListener("mousedown", (e) => e.preventDefault());
      annotateBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const blockId =
          typeof this.node.attrs?.id === "string" ? this.node.attrs.id : "";
        if (blockId) this.onRequestBlockAnnotation?.(blockId);
      });
      actions.append(annotateBtn);
    }
    actions.append(wrapBtn, copyBtn);
    bar.append(langWrap, actions);

    const pre = document.createElement("pre");
    pre.className = "kdoc-code-scroll";
    pre.tabIndex = 0;

    const code = document.createElement("code");
    code.className = "kdoc-code-text";
    pre.appendChild(code);

    figure.append(bar, pre);
    this.contentDOM = code;

    this.buildLanguageControl();
    this.syncDomState();

    if (
      this.view?.dom &&
      typeof this.view.dom.addEventListener === "function"
    ) {
      this.onVisibilitySync = () => {
        if (
          this.menuOpen &&
          this.view.dom.isConnected &&
          !isDomNodeVisibleInEditor(this.dom, this.view.dom)
        ) {
          this.closeMenu();
        }
      };
      this.view.dom.addEventListener(
        EDITOR_VISIBILITY_SYNC_EVENT,
        this.onVisibilitySync,
      );
    }
  }

  private currentLanguage(): string {
    return typeof this.node.attrs.language === "string"
      ? this.node.attrs.language
      : "";
  }

  private effectiveWrap(): boolean {
    if (this.view.editable) {
      return this.node.attrs.wrap === true;
    }
    return this.localWrap;
  }

  private buildLanguageControl(): void {
    this.langControlWrap.innerHTML = "";
    this.langInput = null;
    this.langBadge = null;
    this.langMenu = null;
    this.mermaidConvertBtn = null;

    if (!this.view.editable) {
      const badge = document.createElement("span");
      badge.className = "kdoc-code-lang";
      this.langBadge = badge;
      this.langControlWrap.appendChild(badge);
      return;
    }

    const input = document.createElement("input");
    input.type = "text";
    input.className = "kdoc-code-lang-input";
    input.setAttribute("aria-label", "代码语言");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.placeholder = "纯文本";
    input.autocomplete = "off";
    input.spellcheck = false;

    const menu = document.createElement("div");
    menu.className = "kdoc-code-lang-menu";
    menu.setAttribute("role", "listbox");
    menu.hidden = true;
    menu.addEventListener("mousedown", (e) => {
      // Prevent clicking scrollbar or menu background from blurring the input.
      e.preventDefault();
    });

    input.addEventListener("focus", () => {
      this.openMenu(input.value);
    });
    input.addEventListener("click", () => {
      if (!this.menuOpen) this.openMenu(input.value);
    });
    input.addEventListener("input", () => {
      this.openMenu(input.value);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (!this.menuOpen) {
          this.openMenu(input.value);
        } else if (this.filteredOptions.length > 0) {
          this.activeOptionIndex =
            (this.activeOptionIndex + 1) % this.filteredOptions.length;
          this.renderMenuItems();
        }
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (this.menuOpen && this.filteredOptions.length > 0) {
          this.activeOptionIndex =
            (this.activeOptionIndex - 1 + this.filteredOptions.length) %
            this.filteredOptions.length;
          this.renderMenuItems();
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const picked =
          this.menuOpen &&
          this.activeOptionIndex >= 0 &&
          this.filteredOptions[this.activeOptionIndex]
            ? this.filteredOptions[this.activeOptionIndex]
            : null;
        const nextLang = picked
          ? picked.id === "text"
            ? undefined
            : picked.id
          : sanitizeCodeLanguageInput(input.value);
        this.applySelectedLanguage(nextLang);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        this.suppressBlurCommit = true;
        input.value = this.currentLanguage();
        this.closeMenu();
        input.blur();
        this.view.focus();
        window.setTimeout(() => {
          this.suppressBlurCommit = false;
        }, 0);
        return;
      }
      if (e.key === "Tab") {
        this.suppressBlurCommit = true;
        const nextLang = sanitizeCodeLanguageInput(input.value);
        if (this.langInput) {
          this.langInput.value = nextLang ?? "";
        }
        this.commitLanguage(nextLang);
        this.closeMenu();
        window.setTimeout(() => {
          this.suppressBlurCommit = false;
        }, 0);
      }
    });
    input.addEventListener("blur", () => {
      if (this.blurTimer !== null) {
        window.clearTimeout(this.blurTimer);
      }
      this.blurTimer = window.setTimeout(() => {
        this.blurTimer = null;
        if (this.suppressBlurCommit) {
          this.suppressBlurCommit = false;
          return;
        }
        if (
          typeof document !== "undefined" &&
          document.activeElement === input
        ) {
          return;
        }
        const nextLang = sanitizeCodeLanguageInput(input.value);
        input.value = nextLang ?? "";
        this.commitLanguage(nextLang);
        this.closeMenu();
      }, 120);
    });

    const convertBtn = document.createElement("button");
    convertBtn.type = "button";
    convertBtn.className = "kdoc-code-mermaid-btn";
    convertBtn.textContent = "转为图表";
    convertBtn.hidden = true;
    convertBtn.addEventListener("mousedown", (e) => e.preventDefault());
    convertBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.convertToMermaidBlock();
    });

    this.langInput = input;
    this.langMenu = menu;
    this.mermaidConvertBtn = convertBtn;
    this.langControlWrap.append(input, convertBtn, menu);

    if (!this.onDocPointerDown && typeof document !== "undefined") {
      this.onDocPointerDown = (e: PointerEvent) => {
        if (!this.menuOpen) return;
        const target = e.target as Node | null;
        if (target && this.langControlWrap.contains(target)) return;
        this.suppressBlurCommit = true;
        if (this.langInput) {
          const nextLang = sanitizeCodeLanguageInput(this.langInput.value);
          this.langInput.value = nextLang ?? "";
          this.commitLanguage(nextLang);
        }
        this.closeMenu();
        window.setTimeout(() => {
          this.suppressBlurCommit = false;
        }, 0);
      };
      document.addEventListener("pointerdown", this.onDocPointerDown, true);
    }
  }

  private applySelectedLanguage(nextLang: string | undefined): void {
    this.suppressBlurCommit = true;
    if (this.langInput) {
      this.langInput.value = nextLang ?? "";
    }
    this.commitLanguage(nextLang);
    this.closeMenu();
    this.langInput?.blur();
    this.focusCodeEnd();
    window.setTimeout(() => {
      this.suppressBlurCommit = false;
    }, 0);
  }

  private openMenu(query: string): void {
    if (!this.langMenu || !this.langInput) return;
    if (
      this.view?.dom?.isConnected &&
      !isDomNodeVisibleInEditor(this.dom, this.view.dom)
    ) {
      return;
    }
    const q = query.trim().toLowerCase();
    const cur = this.currentLanguage().toLowerCase();
    // If input equals current language on initial focus, show full list so user can pick easily.
    const filterTerm = q === cur ? "" : q;
    this.filteredOptions = LANGUAGE_SUGGESTIONS.filter((item) => {
      if (!filterTerm) return true;
      if (item.id.toLowerCase().includes(filterTerm)) return true;
      if (item.label.toLowerCase().includes(filterTerm)) return true;
      return (
        item.aliases?.some((alias) =>
          alias.toLowerCase().includes(filterTerm),
        ) ?? false
      );
    });
    this.activeOptionIndex = this.filteredOptions.findIndex(
      (item) => item.id === (cur || "text"),
    );
    this.menuOpen = true;
    this.dom.classList.add("is-lang-open");
    this.langMenu.hidden = false;
    this.langInput.setAttribute("aria-expanded", "true");
    this.renderMenuItems();
  }

  private closeMenu(): void {
    if (!this.langMenu || !this.langInput) return;
    this.menuOpen = false;
    this.dom.classList.remove("is-lang-open");
    this.langMenu.hidden = true;
    this.langInput.setAttribute("aria-expanded", "false");
    this.activeOptionIndex = -1;
  }

  private renderMenuItems(): void {
    if (!this.langMenu) return;
    this.langMenu.innerHTML = "";
    const cur = this.currentLanguage().toLowerCase();

    if (this.filteredOptions.length === 0) {
      const typed = sanitizeCodeLanguageInput(this.langInput?.value ?? "");
      const empty = document.createElement("button");
      empty.type = "button";
      empty.className = "kdoc-code-lang-option is-custom";
      empty.textContent = typed
        ? `使用 "${typed}"（纯文本回退）`
        : "输入任意语言名称按 Enter 确认";
      empty.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      empty.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.applySelectedLanguage(typed);
      });
      this.langMenu.appendChild(empty);
      return;
    }

    for (let i = 0; i < this.filteredOptions.length; i++) {
      const item = this.filteredOptions[i];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "option");
      const isSelected =
        (item.id === "text" && cur === "") ||
        item.id.toLowerCase() === cur ||
        (item.aliases?.some((a) => a.toLowerCase() === cur) ?? false);
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
      btn.className = `kdoc-code-lang-option${
        i === this.activeOptionIndex ? " is-active" : ""
      }${isSelected ? " is-selected" : ""}`;

      const nameSpan = document.createElement("span");
      nameSpan.textContent = item.label;
      const idSpan = document.createElement("span");
      idSpan.className = "kdoc-code-lang-id";
      idSpan.textContent = item.id;
      btn.append(nameSpan, idSpan);

      btn.addEventListener("mousedown", (e) => {
        // Keep input focus intact until click fires so blur does not race selection.
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.applySelectedLanguage(item.id === "text" ? undefined : item.id);
      });
      this.langMenu.appendChild(btn);
    }
  }

  private commitLanguage(nextLang: string | undefined): void {
    const pos = this.getPos();
    if (pos === undefined || !this.view.editable) return;
    const current = this.currentLanguage() || undefined;
    if (current === nextLang) {
      if (this.langInput && document.activeElement !== this.langInput) {
        this.langInput.value = nextLang ?? "";
      }
      return;
    }
    const { tr } = this.view.state;
    tr.setNodeMarkup(pos, undefined, {
      ...this.node.attrs,
      language: nextLang,
    });
    this.view.dispatch(tr);
  }

  private toggleWrap(): void {
    if (!this.view.editable) {
      this.localWrap = !this.localWrap;
      this.syncDomState();
      return;
    }
    const pos = this.getPos();
    if (pos === undefined) return;
    const nextWrap = !(this.node.attrs.wrap === true);
    const { tr } = this.view.state;
    tr.setNodeMarkup(pos, undefined, {
      ...this.node.attrs,
      wrap: nextWrap,
    });
    this.view.dispatch(tr);
  }

  private convertToMermaidBlock(): void {
    const pos = this.getPos();
    if (pos === undefined || !this.view.editable) return;
    const mermaidType = this.view.state.schema.nodes.mermaidBlock;
    if (!mermaidType) return;
    const id =
      typeof this.node.attrs.id === "string" && this.node.attrs.id
        ? this.node.attrs.id
        : undefined;
    const mermaidNode = mermaidType.create({
      ...(id ? { id } : {}),
      code: this.node.textContent,
    });
    const { tr } = this.view.state;
    tr.replaceWith(pos, pos + this.node.nodeSize, mermaidNode);
    this.view.dispatch(tr);
    this.view.focus();
  }

  private focusCodeEnd(): void {
    const pos = this.getPos();
    if (pos === undefined) {
      this.view.focus();
      return;
    }
    const resolved = this.view.state.doc.resolve(
      Math.min(pos + 1, this.view.state.doc.content.size),
    );
    try {
      const tr = this.view.state.tr.setSelection(
        TextSelection.near(resolved, 1),
      );
      this.view.dispatch(tr);
    } catch {
      // Keep current selection if position resolution fails.
    }
    this.view.focus();
  }

  private async handleCopy(): Promise<void> {
    const ok = await copyCodeText(this.node.textContent);
    if (!ok) return;
    if (this.copyTimer !== null) {
      window.clearTimeout(this.copyTimer);
    }
    this.copyBtn.classList.add("copied");
    this.copyBtn.setAttribute("aria-label", "已复制");
    this.copyBtn.title = "已复制";
    this.copyTimer = window.setTimeout(() => {
      this.copyBtn.classList.remove("copied");
      this.copyBtn.setAttribute("aria-label", "复制代码");
      this.copyBtn.title = "复制代码";
      this.copyTimer = null;
    }, 1400);
  }

  private syncDomState(): void {
    const language = this.currentLanguage();
    const wrap = this.effectiveWrap();

    if (language) {
      this.dom.setAttribute("data-language", language);
    } else {
      this.dom.removeAttribute("data-language");
    }

    if (wrap) {
      this.dom.setAttribute("data-wrap", "true");
    } else {
      this.dom.removeAttribute("data-wrap");
    }

    const wrapLabel = wrap ? "取消自动换行" : "自动换行";
    this.wrapBtn.setAttribute("aria-pressed", wrap ? "true" : "false");
    this.wrapBtn.setAttribute("aria-label", wrapLabel);
    this.wrapBtn.title = wrapLabel;

    if (this.langInput) {
      if (
        typeof document === "undefined" ||
        document.activeElement !== this.langInput
      ) {
        this.langInput.value = language;
      }
      const isPlainOrUnknown =
        Boolean(language) &&
        language.toLowerCase() !== "mermaid" &&
        normalizeCodeLanguage(language) === "";
      this.langInput.toggleAttribute("data-unknown-lang", isPlainOrUnknown);
      this.langInput.title = isPlainOrUnknown
        ? `${language}（未匹配高亮器，已按纯文本展示）`
        : "选择或输入代码语言";
    }
    if (this.langBadge) {
      this.langBadge.textContent = language || "代码";
    }
    if (this.mermaidConvertBtn) {
      this.mermaidConvertBtn.hidden = language.toLowerCase() !== "mermaid";
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    if (this.view.editable) {
      this.localWrap = node.attrs.wrap === true;
    }
    const wantsInput = this.view.editable;
    if (wantsInput !== Boolean(this.langInput)) {
      this.buildLanguageControl();
    }
    this.syncDomState();
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target as Node | null;
    return Boolean(target && this.bar.contains(target));
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    if (mutation.type === "selection") return false;
    if (this.bar.contains(mutation.target)) return true;
    if (mutation.target === this.dom && mutation.type === "attributes") {
      return true;
    }
    return false;
  }

  destroy(): void {
    if (this.copyTimer !== null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
    if (this.blurTimer !== null) {
      window.clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }
    if (this.onDocPointerDown && typeof document !== "undefined") {
      document.removeEventListener("pointerdown", this.onDocPointerDown, true);
      this.onDocPointerDown = null;
    }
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
