// CodeBlock 节点视图（codeBlock）：
// 1. 顶部工具条（kdoc-code-bar）：
//    - 左侧：折叠三角按钮 + 可直接编辑的代码块名称（仅读态只显示已有名称）；
//    - 右侧：语言选择/搜索下拉（支持任意语言名，无高亮器自动回退纯文本）、
//      可选批注按钮、「自动换行」切换与「复制」按钮。
// 2. 正文区由 ProseMirror contentDOM 接管，配合 codeHighlightPlugin 实时高亮。
// 3. 底部居中拖拽手柄可调整高度，超出后显示内部纵向滚动条（PDF/DOCX 导出始终展开显示全部内容）。
// eslint-disable-next-line import/no-internal-modules
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
// eslint-disable-next-line import/no-internal-modules
import { TextSelection } from "@tiptap/pm/state";
// eslint-disable-next-line import/no-internal-modules
import type { EditorView, NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import {
  CODE_CHECK_ICON_SVG,
  CODE_CHEVRON_ICON_SVG,
  CODE_COLLAPSE_ICON_SVG,
  CODE_COPY_ICON_SVG,
  CODE_WRAP_ICON_SVG,
  SUPPORTED_CODE_LANGUAGES,
  normalizeCodeLanguage,
} from "@docfabric/kdoc-renderer";
import {
  EDITOR_VISIBILITY_SYNC_EVENT,
  isDomNodeVisibleInEditor,
} from "./domVisibility.ts";
import {
  isBlockEditableInView,
  subscribeBlockPermissionSync,
} from "./blockPermission.ts";
import { getActiveElementInRoot, isEventInsideNode } from "./domRoot.ts";

interface NodeViewConstructorProps {
  node: ProseMirrorNode;
  view: EditorView;
  getPos: () => number | undefined;
  onRequestBlockAnnotation?: (blockId: string) => void;
}

const CODE_ANNOTATE_ICON_SVG =
  '<svg data-icon="comment" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4H5a2 2 0 0 0-2 2v14l4-4h12a2 2 0 0 0 2-2v-2"/><path d="M18 3v6"/><path d="M15 6h6"/><path d="M7 8h6"/><path d="M7 12h4"/></svg>';

const MIN_CODE_HEIGHT = 80;
const MAX_CODE_HEIGHT = 2000;
const KEYBOARD_RESIZE_STEP = 24;
const MAX_TITLE_LENGTH = 200;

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

export function clampCodeBlockHeight(value: number): number {
  if (!Number.isFinite(value)) return MIN_CODE_HEIGHT;
  return Math.max(
    MIN_CODE_HEIGHT,
    Math.min(MAX_CODE_HEIGHT, Math.round(value)),
  );
}

function findScrollAncestor(el: HTMLElement): HTMLElement | null {
  if (typeof window === "undefined") return null;
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const style = window.getComputedStyle(cur);
    const oy = style.overflowY;
    if (oy === "auto" || oy === "scroll" || oy === "overlay") {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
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
  private collapseBtn: HTMLButtonElement;
  private titleWrap: HTMLElement;
  private titleInput: HTMLInputElement | null = null;
  private titleSpan: HTMLElement | null = null;
  private langControlWrap: HTMLElement;
  private langInput: HTMLInputElement | null = null;
  private langBadge: HTMLElement | null = null;
  private langMenu: HTMLElement | null = null;
  private mermaidConvertBtn: HTMLButtonElement | null = null;
  private wrapBtn: HTMLButtonElement;
  private copyBtn: HTMLButtonElement;
  private scrollEl: HTMLPreElement;
  private resizeHandle: HTMLElement;
  private onRequestBlockAnnotation?: (blockId: string) => void;
  private localWrap: boolean;
  private localCollapsed: boolean;
  private menuOpen = false;
  private suppressBlurCommit = false;
  private titleComposing = false;
  private activeOptionIndex = -1;
  private filteredOptions: LanguageSuggestion[] = [];
  private copyTimer: number | null = null;
  private blurTimer: number | null = null;
  private titleCommitTimer: number | null = null;
  private resizeCleanup: (() => void) | null = null;
  private onDocPointerDown: ((e: PointerEvent) => void) | null = null;
  private onVisibilitySync: (() => void) | null = null;
  private unsubscribePerm: () => void = () => {};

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
    this.localCollapsed = node.attrs.collapsed === true;

    const figure = document.createElement("figure");
    figure.className = "kdoc-code";
    this.dom = figure;

    const bar = document.createElement("figcaption");
    bar.className = "kdoc-code-bar";
    bar.contentEditable = "false";
    this.bar = bar;

    const barLeft = document.createElement("div");
    barLeft.className = "kdoc-code-bar-left";

    const collapseBtn = document.createElement("button");
    collapseBtn.type = "button";
    collapseBtn.className = "kdoc-code-btn kdoc-code-collapse-btn";
    collapseBtn.setAttribute("data-collapse-code", "");
    collapseBtn.innerHTML = CODE_COLLAPSE_ICON_SVG;
    collapseBtn.addEventListener("mousedown", (e) => e.preventDefault());
    collapseBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggleCollapse();
    });
    this.collapseBtn = collapseBtn;

    const titleWrap = document.createElement("div");
    titleWrap.className = "kdoc-code-title-control";
    this.titleWrap = titleWrap;

    barLeft.append(collapseBtn, titleWrap);

    const actions = document.createElement("div");
    actions.className = "kdoc-code-actions";

    const langWrap = document.createElement("div");
    langWrap.className = "kdoc-code-lang-control";
    this.langControlWrap = langWrap;

    const makeSep = () => {
      const sep = document.createElement("span");
      sep.className = "kdoc-code-sep";
      sep.setAttribute("aria-hidden", "true");
      return sep;
    };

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

    actions.append(langWrap, makeSep());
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
    bar.append(barLeft, actions);

    const pre = document.createElement("pre");
    pre.className = "kdoc-code-scroll";
    pre.tabIndex = 0;
    this.scrollEl = pre;

    const code = document.createElement("code");
    code.className = "kdoc-code-text";
    pre.appendChild(code);

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "kdoc-code-resize-handle";
    resizeHandle.setAttribute("role", "separator");
    resizeHandle.setAttribute("aria-orientation", "horizontal");
    resizeHandle.setAttribute("aria-label", "调整代码块高度");
    resizeHandle.setAttribute("data-resize-code", "");
    resizeHandle.title = "拖动调整高度，双击恢复自适应";
    resizeHandle.tabIndex = 0;
    resizeHandle.contentEditable = "false";
    const pill = document.createElement("span");
    pill.className = "kdoc-code-resize-pill";
    pill.setAttribute("aria-hidden", "true");
    resizeHandle.appendChild(pill);
    resizeHandle.addEventListener("pointerdown", (e) => this.startResize(e));
    resizeHandle.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.commitHeight(undefined);
    });
    resizeHandle.addEventListener("keydown", (e) =>
      this.handleResizeKeyDown(e),
    );
    this.resizeHandle = resizeHandle;

    figure.append(bar, pre, resizeHandle);
    this.contentDOM = code;

    this.buildTitleControl();
    this.buildLanguageControl();
    this.syncDomState();
    this.unsubscribePerm = subscribeBlockPermissionSync(this.view, () => {
      if (!this.canEdit() && this.menuOpen) {
        this.closeMenu();
      }
      const wantsEditable = this.canEdit();
      if (wantsEditable !== Boolean(this.titleInput)) {
        this.buildTitleControl();
      }
      if (wantsEditable !== Boolean(this.langInput)) {
        this.buildLanguageControl();
      }
      this.syncDomState();
    });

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

  private canEdit(): boolean {
    return isBlockEditableInView(this.view, this.getPos);
  }

  private currentLanguage(): string {
    return typeof this.node.attrs.language === "string"
      ? this.node.attrs.language
      : "";
  }

  private currentTitle(): string {
    return typeof this.node.attrs.title === "string"
      ? this.node.attrs.title.slice(0, MAX_TITLE_LENGTH)
      : "";
  }

  private currentHeight(): number | undefined {
    const h = this.node.attrs.height;
    return typeof h === "number" &&
      Number.isInteger(h) &&
      h >= MIN_CODE_HEIGHT &&
      h <= MAX_CODE_HEIGHT
      ? h
      : undefined;
  }

  private effectiveWrap(): boolean {
    if (this.canEdit()) {
      return this.node.attrs.wrap === true;
    }
    return this.localWrap;
  }

  private effectiveCollapsed(): boolean {
    if (this.canEdit()) {
      return this.node.attrs.collapsed === true;
    }
    return this.localCollapsed;
  }

  private buildTitleControl(): void {
    this.titleWrap.innerHTML = "";
    this.titleInput = null;
    this.titleSpan = null;

    if (!this.canEdit()) {
      const span = document.createElement("span");
      span.className = "kdoc-code-title";
      this.titleSpan = span;
      this.titleWrap.appendChild(span);
      return;
    }

    const input = document.createElement("input");
    input.type = "text";
    input.className = "kdoc-code-title-input";
    input.setAttribute("data-code-title-input", "");
    input.setAttribute("aria-label", "代码块名称");
    input.placeholder = "代码块名称";
    input.maxLength = MAX_TITLE_LENGTH;
    input.autocomplete = "off";
    input.spellcheck = false;

    input.addEventListener("compositionstart", () => {
      this.titleComposing = true;
      if (this.titleCommitTimer !== null) {
        window.clearTimeout(this.titleCommitTimer);
        this.titleCommitTimer = null;
      }
    });
    input.addEventListener("compositionend", () => {
      this.titleComposing = false;
      this.scheduleTitleCommit(input.value);
    });
    input.addEventListener("input", () => {
      if (this.titleComposing) return;
      this.scheduleTitleCommit(input.value);
    });
    input.addEventListener("keydown", (e) => {
      if (this.titleComposing || e.isComposing) return;
      if (e.key === "Enter") {
        e.preventDefault();
        this.flushTitleCommit(input.value);
        input.blur();
        if (!this.effectiveCollapsed()) {
          this.focusCodeEnd();
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (this.titleCommitTimer !== null) {
          window.clearTimeout(this.titleCommitTimer);
          this.titleCommitTimer = null;
        }
        input.value = this.currentTitle();
        input.blur();
        this.view.focus();
        return;
      }
      if (e.key === "Tab") {
        this.flushTitleCommit(input.value);
      }
    });
    input.addEventListener("blur", () => {
      if (this.titleComposing) return;
      this.flushTitleCommit(input.value);
    });

    this.titleInput = input;
    this.titleWrap.appendChild(input);
  }

  private scheduleTitleCommit(raw: string): void {
    if (this.titleCommitTimer !== null) {
      window.clearTimeout(this.titleCommitTimer);
    }
    this.titleCommitTimer = window.setTimeout(() => {
      this.titleCommitTimer = null;
      this.commitTitle(raw);
    }, 250);
  }

  private flushTitleCommit(raw: string): void {
    if (this.titleCommitTimer !== null) {
      window.clearTimeout(this.titleCommitTimer);
      this.titleCommitTimer = null;
    }
    this.commitTitle(raw);
  }

  private commitTitle(raw: string): void {
    const pos = this.getPos();
    if (pos === undefined || !this.canEdit()) return;
    const cleaned = raw.trim().slice(0, MAX_TITLE_LENGTH);
    const nextTitle = cleaned === "" ? undefined : cleaned;
    const current = this.currentTitle() || undefined;
    if (current === nextTitle) return;
    const { tr } = this.view.state;
    tr.setNodeMarkup(pos, undefined, {
      ...this.node.attrs,
      title: nextTitle,
    });
    this.view.dispatch(tr);
  }

  private buildLanguageControl(): void {
    this.langControlWrap.innerHTML = "";
    this.langInput = null;
    this.langBadge = null;
    this.langMenu = null;
    this.mermaidConvertBtn = null;

    if (!this.canEdit()) {
      const badge = document.createElement("span");
      badge.className = "kdoc-code-lang";
      this.langBadge = badge;
      this.langControlWrap.appendChild(badge);
      return;
    }

    const field = document.createElement("div");
    field.className = "kdoc-code-lang-field";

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

    const chevron = document.createElement("span");
    chevron.className = "kdoc-code-lang-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.innerHTML = CODE_CHEVRON_ICON_SVG;

    field.append(input, chevron);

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
        if (getActiveElementInRoot(input) === input) {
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
    this.langControlWrap.append(convertBtn, field, menu);

    if (!this.onDocPointerDown && typeof document !== "undefined") {
      this.onDocPointerDown = (e: PointerEvent) => {
        if (!this.menuOpen) return;
        if (isEventInsideNode(e, this.langControlWrap)) return;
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
    if (!this.effectiveCollapsed()) {
      this.focusCodeEnd();
    }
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
      this.syncLangMenuPadding();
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

    this.syncLangMenuPadding();
  }

  private syncLangMenuPadding(): void {
    const menu = this.langMenu;
    if (!menu || menu.hidden) return;
    if (typeof window === "undefined") return;
    const cs = window.getComputedStyle(menu);
    const borderX =
      (parseFloat(cs.borderLeftWidth) || 0) +
      (parseFloat(cs.borderRightWidth) || 0);
    const sbWidth = Math.max(0, menu.offsetWidth - menu.clientWidth - borderX);
    menu.style.paddingLeft = "6px";
    menu.style.paddingRight = `${Math.max(0, 6 - sbWidth)}px`;
  }

  private commitLanguage(nextLang: string | undefined): void {
    const pos = this.getPos();
    if (pos === undefined || !this.canEdit()) return;
    const current = this.currentLanguage() || undefined;
    if (current === nextLang) {
      if (
        this.langInput &&
        getActiveElementInRoot(this.langInput) !== this.langInput
      ) {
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

  private toggleCollapse(): void {
    if (!this.canEdit()) {
      this.localCollapsed = !this.localCollapsed;
      this.syncDomState();
      return;
    }
    const pos = this.getPos();
    if (pos === undefined) return;
    const nextCollapsed = !(this.node.attrs.collapsed === true);
    const { tr } = this.view.state;
    tr.setNodeMarkup(pos, undefined, {
      ...this.node.attrs,
      collapsed: nextCollapsed,
    });
    this.view.dispatch(tr);
  }

  private toggleWrap(): void {
    if (!this.canEdit()) {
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

  private startResize(event: PointerEvent): void {
    if (!this.canEdit() || this.effectiveCollapsed()) return;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    this.resizeCleanup?.();

    const startY = event.clientY;
    const startRect = this.scrollEl.getBoundingClientRect();
    const rawScale =
      this.scrollEl.offsetHeight > 0
        ? startRect.height / this.scrollEl.offsetHeight
        : 1;
    const safeScale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
    const rawStartHeight =
      startRect.height > 0
        ? startRect.height / safeScale
        : (this.currentHeight() ?? 160);
    let latestHeight = clampCodeBlockHeight(rawStartHeight);

    const scrollContainer = findScrollAncestor(this.dom);
    const getScrollTop = () =>
      scrollContainer ? scrollContainer.scrollTop : window.scrollY;
    const startScrollTop = getScrollTop();

    // Reserve temporary margin-bottom equal to any shrink delta so shrinking near
    // the bottom of the scroll container never clamps scrollTop and shifts the handle.
    const prevMarginBottom = this.dom.style.marginBottom;
    const baseMarginPx =
      typeof window !== "undefined"
        ? parseFloat(window.getComputedStyle(this.dom).marginBottom) || 0
        : 0;
    const prevScrollAnchor = scrollContainer?.style.overflowAnchor ?? "";
    const prevRootCursor = document.documentElement.style.cursor;
    const prevRootUserSelect = document.documentElement.style.userSelect;

    if (scrollContainer) {
      scrollContainer.style.overflowAnchor = "none";
    }
    document.documentElement.style.cursor = "ns-resize";
    document.documentElement.style.userSelect = "none";
    this.dom.classList.add("is-resizing");
    this.dom.setAttribute("data-height", String(latestHeight));

    const pointerId = event.pointerId;
    try {
      this.resizeHandle.setPointerCapture?.(pointerId);
    } catch {
      // Ignore capture errors in synthetic DOM environments.
    }

    let lastClientY = startY;

    const applyPreviewHeight = () => {
      const scrollDelta = getScrollTop() - startScrollTop;
      const deltaY = lastClientY - startY + scrollDelta;
      const nextHeight = clampCodeBlockHeight(
        rawStartHeight + deltaY / safeScale,
      );
      if (nextHeight === latestHeight && this.scrollEl.style.height) return;
      latestHeight = nextHeight;
      this.scrollEl.style.height = `${nextHeight}px`;
      const slack = Math.max(0, rawStartHeight - nextHeight);
      this.dom.style.marginBottom =
        slack > 0 ? `${baseMarginPx + slack}px` : prevMarginBottom;
    };

    const onMove = (e: PointerEvent) => {
      lastClientY = e.clientY;
      applyPreviewHeight();
    };

    const onScroll = () => {
      applyPreviewHeight();
    };

    const scrollTarget: EventTarget = scrollContainer ?? window;

    const restoreStyles = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      scrollTarget.removeEventListener("scroll", onScroll, true);
      try {
        this.resizeHandle.releasePointerCapture?.(pointerId);
      } catch {
        // Ignore release errors.
      }
      this.dom.style.marginBottom = prevMarginBottom;
      if (scrollContainer) {
        scrollContainer.style.overflowAnchor = prevScrollAnchor;
      }
      document.documentElement.style.cursor = prevRootCursor;
      document.documentElement.style.userSelect = prevRootUserSelect;
      this.dom.classList.remove("is-resizing");
    };

    const finish = (commit: boolean) => {
      restoreStyles();
      this.resizeCleanup = null;
      if (commit) {
        this.commitHeight(latestHeight);
      } else {
        this.syncDomState();
      }
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    scrollTarget.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });

    this.resizeCleanup = () => {
      restoreStyles();
    };
  }

  private handleResizeKeyDown(e: KeyboardEvent): void {
    if (!this.canEdit() || this.effectiveCollapsed()) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const base =
        this.currentHeight() ??
        Math.round(this.scrollEl.getBoundingClientRect().height || 160);
      this.commitHeight(clampCodeBlockHeight(base + KEYBOARD_RESIZE_STEP));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const base =
        this.currentHeight() ??
        Math.round(this.scrollEl.getBoundingClientRect().height || 160);
      this.commitHeight(clampCodeBlockHeight(base - KEYBOARD_RESIZE_STEP));
    }
  }

  private commitHeight(nextHeight: number | undefined): void {
    const pos = this.getPos();
    if (pos === undefined || !this.canEdit()) return;
    const normalized =
      nextHeight === undefined ? undefined : clampCodeBlockHeight(nextHeight);
    if (this.currentHeight() === normalized) {
      this.syncDomState();
      return;
    }
    const { tr } = this.view.state;
    tr.setNodeMarkup(pos, undefined, {
      ...this.node.attrs,
      height: normalized,
    });
    this.view.dispatch(tr);
  }

  private convertToMermaidBlock(): void {
    const pos = this.getPos();
    if (pos === undefined || !this.canEdit()) return;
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
    const title = this.currentTitle();
    const wrap = this.effectiveWrap();
    const collapsed = this.effectiveCollapsed();
    const height = this.currentHeight();

    if (language) {
      this.dom.setAttribute("data-language", language);
    } else {
      this.dom.removeAttribute("data-language");
    }

    if (title) {
      this.dom.setAttribute("data-title", title);
    } else {
      this.dom.removeAttribute("data-title");
    }

    if (wrap) {
      this.dom.setAttribute("data-wrap", "true");
    } else {
      this.dom.removeAttribute("data-wrap");
    }

    if (collapsed) {
      this.dom.setAttribute("data-collapsed", "true");
    } else {
      this.dom.removeAttribute("data-collapsed");
    }

    if (!this.dom.classList.contains("is-resizing")) {
      if (height !== undefined) {
        this.dom.setAttribute("data-height", String(height));
        this.scrollEl.style.height = `${height}px`;
      } else {
        this.dom.removeAttribute("data-height");
        this.scrollEl.style.height = "";
      }
    }

    const collapseLabel = collapsed ? "展开代码块" : "折叠代码块";
    this.collapseBtn.setAttribute(
      "aria-expanded",
      collapsed ? "false" : "true",
    );
    this.collapseBtn.setAttribute("aria-label", collapseLabel);
    this.collapseBtn.title = collapseLabel;

    const wrapLabel = wrap ? "取消自动换行" : "自动换行";
    this.wrapBtn.setAttribute("aria-pressed", wrap ? "true" : "false");
    this.wrapBtn.setAttribute("aria-label", wrapLabel);
    this.wrapBtn.title = wrapLabel;

    if (this.titleInput) {
      if (
        !this.titleComposing &&
        getActiveElementInRoot(this.titleInput) !== this.titleInput
      ) {
        this.titleInput.value = title;
      }
    }
    if (this.titleSpan) {
      this.titleSpan.textContent = title;
      this.titleSpan.hidden = !title;
    }

    if (this.langInput) {
      if (getActiveElementInRoot(this.langInput) !== this.langInput) {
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

    this.resizeHandle.hidden = !this.canEdit() || collapsed;
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    if (this.canEdit()) {
      this.localWrap = node.attrs.wrap === true;
      this.localCollapsed = node.attrs.collapsed === true;
    }
    const wantsEditable = this.canEdit();
    if (wantsEditable !== Boolean(this.titleInput)) {
      this.buildTitleControl();
    }
    if (wantsEditable !== Boolean(this.langInput)) {
      this.buildLanguageControl();
    }
    this.syncDomState();
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target as Node | null;
    if (!target) return false;
    return this.bar.contains(target) || this.resizeHandle.contains(target);
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    if (mutation.type === "selection") return false;
    if (
      this.bar.contains(mutation.target) ||
      this.resizeHandle.contains(mutation.target)
    ) {
      return true;
    }
    if (
      (mutation.target === this.dom || mutation.target === this.scrollEl) &&
      mutation.type === "attributes"
    ) {
      return true;
    }
    return false;
  }

  destroy(): void {
    this.unsubscribePerm();
    this.resizeCleanup?.();
    if (this.copyTimer !== null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
    if (this.blurTimer !== null) {
      window.clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }
    if (this.titleCommitTimer !== null) {
      window.clearTimeout(this.titleCommitTimer);
      this.titleCommitTimer = null;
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
