// 编辑态横向页签：顶栏（NodeView 所有）+ 面板容器（contentDOM，PM 所有）。
// 页签标题统一收进顶栏，正文面板一次只显示一个。共享渲染器输出同一份静
// 态结构（读者端由 attachKdocTabs 提供行为），编辑器与读者视觉同源。
//
// 【关键约束】可见性只能由 NodeView 自有的 dom 属性（data-kdoc-tabs-active）
// 驱动 CSS，绝不允许写 PM 管理的 section 元素属性（contentDOM 内）。原因：
// ProseMirror 把 contentDOM 内的属性变更当作内容变更——registerMutation
// 返回覆盖整节点的区间 → markDirty → updateState 重绘重建面板 DOM → 属性
// 丢失 → 再次补写 → 无限乒乓（2026-11-26 FAQ 页含 tabs 块进入即卡死的根因，
// 见 docs/issues/evidence/editor-polish-2026-11-26.md）。顶栏在 contentDOM
// 之外，按钮 aria 状态的写回是安全的。
//
// 子节点（tab 的 label 属性、增删）不会触发本 NodeView 的 update——顶栏经
// MutationObserver 从 DOM 重新同步（只读面板、只写顶栏），所有写入做等值
// 守卫，避免观察者自触发形成回环。

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { dispatchEditorVisibilitySync } from "./domVisibility.ts";

const labelOfSection = (section: Element): string =>
  section.querySelector(".kdoc-tab-label")?.textContent ?? "";

/**
 * 反查某个 section 所属的 TabsNodeView 并激活对应页签。目录跳转/锚点定位
 * 落在被隐藏面板里时先展开它，再由调用方滚动定位。section 面板元素 →
 * contentDOM 的注册表在 NodeView 重建后自然失效（WeakMap）。
 */
const viewsByPanels = new WeakMap<HTMLElement, TabsNodeView>();

export function revealTabSection(section: Element): boolean {
  const panels = section.closest(".kdoc-tabs-panels");
  if (!panels) return false;
  const view = viewsByPanels.get(panels as HTMLElement);
  if (!view) return false;
  return view.reveal(section);
}

export class TabsNodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;

  private view: EditorView | null;
  private getPos: (() => number | undefined) | null;
  private bar: HTMLElement;
  private active = 0;
  private observer: MutationObserver;

  constructor(props: {
    node: ProseMirrorNode;
    view?: EditorView;
    getPos?: () => number | undefined;
  }) {
    this.view = props.view ?? null;
    this.getPos = props.getPos ?? null;
    this.dom = document.createElement("div");
    this.dom.className = "kdoc-tabs";
    // NodeView 绕过 toDOM：补齐壳上与 toDOM 同形的块定位属性，让块轨/
    // 高亮/scrollToBlock 等按 data-block-id 查找的路径对 tabs 容器照常工作。
    const blockId = props.node.attrs?.id;
    if (typeof blockId === "string" && blockId)
      this.dom.setAttribute("data-block-id", blockId);
    this.dom.setAttribute("data-node", "tabs");
    this.bar = document.createElement("div");
    this.bar.className = "kdoc-tabs-bar";
    this.bar.setAttribute("role", "tablist");
    // 顶栏不是正文：contenteditable=false 让 PM 不把按钮当成可编辑内容；
    // 面板容器保持默认可编辑，tab 节点内部照常输入。
    this.bar.setAttribute("contenteditable", "false");
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "kdoc-tabs-panels";
    this.dom.append(this.bar, this.contentDOM);
    viewsByPanels.set(this.contentDOM, this);
    // 只观察结构/文本变化（label 编辑、面板增删）；不观察 attributes——
    // 本视图从不写面板属性，PM/浏览器对 section 的属性变化也无须响应。
    this.observer = new MutationObserver(() => this.sync());
    this.observer.observe(this.contentDOM, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    this.bar.addEventListener("click", this.onClick);
    // 阻止按压顶栏触发 PM 的光标/选区逻辑（按钮点击仍然触发）；若焦点
    // 当前在编辑器外的工具条输入框（如顶部「标签页」改名框），先失焦提交
    // 当前页签的修改，避免切换页签后丢失或写错目标。
    this.bar.addEventListener("mousedown", (event) => {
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
    this.sync();
  }

  private sections(): HTMLElement[] {
    return Array.from(this.contentDOM.children).filter(
      (element): element is HTMLElement =>
        element.classList.contains("kdoc-tab"),
    );
  }

  private onClick = (event: Event) => {
    // 不用 instanceof Element/HTMLElement：测试与宿主可能存在多 realm DOM。
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== "function") return;
    const button = target.closest(".kdoc-tab-btn");
    if (!button) {
      if (target.closest(".kdoc-tabs-bar")) {
        event.preventDefault();
        this.selectActiveTabContent();
      }
      return;
    }
    const index = Number(button.getAttribute("data-kdoc-tab"));
    this.active = Number.isInteger(index) ? index : this.active;
    event.preventDefault();
    this.sync();
    this.selectActiveTabContent();
  };

  /**
   * 把 PM 选区移入激活页签的正文开头：顶部「标签页」名称输入框跟随选区
   * （editor.getAttributes("tab")），点击标题也必须能改名——否则只有点进
   * 内容区域才会切换编辑目标。
   */
  private selectActiveTabContent() {
    const view = this.view;
    if (!view || view.isDestroyed || !view.editable) return;
    const doc = view.state.doc;
    let tabStart: number | null = null;
    try {
      const tabsPos = this.getPos?.();
      if (typeof tabsPos === "number") {
        const tabsNode = doc.nodeAt(tabsPos);
        if (
          tabsNode?.type.name === "tabs" &&
          this.active >= 0 &&
          this.active < tabsNode.childCount
        ) {
          let offset = 0;
          for (let i = 0; i < this.active; i += 1) {
            offset += tabsNode.child(i).nodeSize;
          }
          tabStart = tabsPos + 1 + offset;
        }
      }
    } catch {
      tabStart = null;
    }
    if (tabStart !== null) {
      const inside = Math.max(0, Math.min(tabStart + 1, doc.content.size));
      view.dispatch(
        view.state.tr.setSelection(Selection.near(doc.resolve(inside), 1)),
      );
      return;
    }
    const section = this.sections()[this.active];
    if (!section) return;
    let pos: number;
    try {
      pos = view.posAtDOM(
        section.querySelector(".kdoc-tab-body") ?? section,
        0,
      );
    } catch {
      return;
    }
    const clamped = Math.max(0, Math.min(pos, doc.content.size));
    const $pos = doc.resolve(clamped);
    // posAtDOM 返回页签节点之前的位置；节点后紧邻时进入其内容内部。
    const inside = $pos.nodeAfter?.type.name === "tab" ? $pos.pos + 1 : clamped;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.near(doc.resolve(inside))),
    );
  }

  /** 把给定面板切为激活页并同步可见性；面板不属于本视图时返回 false。 */
  reveal(section: Element): boolean {
    if (!section.classList.contains("kdoc-tab")) return false;
    const sections = this.sections();
    const index = sections.indexOf(section as HTMLElement);
    if (index < 0) return false;
    this.active = index;
    this.sync();
    return true;
  }

  private sync() {
    const sections = this.sections();
    const labels = sections.map(labelOfSection);
    const buttons = Array.from(this.bar.children);
    const rebuild =
      buttons.length !== sections.length ||
      buttons.some((button, index) => button.textContent !== labels[index]);
    if (rebuild) {
      this.bar.replaceChildren(
        ...labels.map((label, index) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "kdoc-tab-btn";
          button.setAttribute("role", "tab");
          button.setAttribute("data-kdoc-tab", String(index));
          button.textContent = label;
          return button;
        }),
      );
    }
    if (this.active >= sections.length) this.active = sections.length - 1;
    if (this.active < 0) this.active = 0;
    Array.from(this.bar.children).forEach((button, index) => {
      const selected = index === this.active;
      const next = selected ? "true" : "false";
      if (button.getAttribute("aria-selected") !== next)
        button.setAttribute("aria-selected", next);
      if (selected) {
        if (button.hasAttribute("tabindex")) button.removeAttribute("tabindex");
      } else if (button.getAttribute("tabindex") !== "-1")
        button.setAttribute("tabindex", "-1");
    });
    // 面板可见性：只写 NodeView 自有的 dom 属性（CSS nth-child 按
    // data-kdoc-tabs-active 显示激活面板）；面板元素本身零写入。
    const prev = this.dom.getAttribute("data-kdoc-tabs-active");
    const next = String(this.active);
    const changed = prev !== null && prev !== next;
    if (prev !== next) this.dom.setAttribute("data-kdoc-tabs-active", next);
    if (changed && this.dom.isConnected) {
      if (typeof document !== "undefined") {
        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          typeof activeEl.blur === "function" &&
          this.contentDOM.contains(activeEl)
        ) {
          const activePanel = sections[this.active];
          if (!activePanel || !activePanel.contains(activeEl)) {
            activeEl.blur();
          }
        }
      }
      dispatchEditorVisibilitySync(this.view?.dom ?? this.dom);
    }
  }

  update(node: ProseMirrorNode): boolean {
    // 顶栏与可见性完全从 DOM 同步（子节点变化不触发本 update），节点对象
    // 无需持有；仅做类型核对与块 id 属性同步。
    if (node.type.name !== "tabs") return false;
    const blockId = node.attrs?.id;
    if (typeof blockId === "string" && blockId) {
      if (this.dom.getAttribute("data-block-id") !== blockId)
        this.dom.setAttribute("data-block-id", blockId);
    } else if (this.dom.hasAttribute("data-block-id"))
      this.dom.removeAttribute("data-block-id");
    this.sync();
    return true;
  }

  destroy() {
    this.observer.disconnect();
    viewsByPanels.delete(this.contentDOM);
  }

  stopEvent(event: Event): boolean {
    // 顶栏事件归 NodeView；面板内的输入/选区事件必须交还 PM。
    const target = event.target;
    return target instanceof Node && this.bar.contains(target);
  }

  ignoreMutation(): boolean {
    // contentDOM 内的文本/结构变化由 PM 处理；本视图只写自有 DOM，不参与。
    return true;
  }
}
