// 平铺分段容器 `section` 的轻量 NodeView（P2-T180 / ADR-083 / Spec §2.1 & §7.4）。
// - 挂载宿主提供的 BlockChromeAdapter 块头/块尾 DOM 插槽；
// - 插槽容器标记 contenteditable="false" 并通过 stopEvent 阻断冒泡，确保按钮点击不干扰光标；
// - 权限版本变化时由 chromeSync 回调触发 updateHeader / updateFooter 与块属性刷新。

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView, NodeView } from "@tiptap/pm/view";
import {
  getBlockPermissionVersion,
  resolveBlockPermissionAt,
  type BlockChromeAdapter,
  type BlockChromeContext,
} from "./blockPermission.ts";

const sectionViewRegistry = new WeakMap<EditorView, Set<SectionNodeView>>();

function registerSectionView(view: EditorView, nv: SectionNodeView) {
  let set = sectionViewRegistry.get(view);
  if (!set) {
    set = new Set();
    sectionViewRegistry.set(view, set);
  }
  set.add(nv);
}

function unregisterSectionView(view: EditorView, nv: SectionNodeView) {
  const set = sectionViewRegistry.get(view);
  if (!set) return;
  set.delete(nv);
  if (set.size === 0) sectionViewRegistry.delete(view);
}

export const sectionChromeSyncKey = new PluginKey("kdocSectionChromeSync");

export function createSectionChromeSyncPlugin(): Plugin {
  return new Plugin({
    key: sectionChromeSyncKey,
    view() {
      return {
        update(view, prevState) {
          if (
            getBlockPermissionVersion(view.state) ===
            getBlockPermissionVersion(prevState)
          ) {
            return;
          }
          const views = sectionViewRegistry.get(view);
          if (!views) return;
          for (const nv of views) {
            nv.syncChrome();
          }
        },
      };
    },
  });
}

export class SectionNodeView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;

  private node: ProseMirrorNode;
  private view: EditorView;
  private getPos: () => number | undefined;
  private adapter: BlockChromeAdapter | undefined;
  private headerSlot: HTMLElement;
  private footerSlot: HTMLElement;
  private headerEl: HTMLElement | null = null;
  private footerEl: HTMLElement | null = null;
  private appliedAttrKeys = new Set<string>();
  private lastVersion = -1;

  constructor(props: {
    node: ProseMirrorNode;
    view: EditorView;
    getPos: () => number | undefined;
    adapter?: BlockChromeAdapter;
  }) {
    this.node = props.node;
    this.view = props.view;
    this.getPos = props.getPos;
    this.adapter = props.adapter;

    this.dom = document.createElement("section");
    this.dom.className = "kdoc-section";
    this.dom.setAttribute("data-node", "section");
    const blockId =
      typeof props.node.attrs?.id === "string" ? props.node.attrs.id : "";
    if (blockId) {
      this.dom.setAttribute("data-block-id", blockId);
    }

    this.headerSlot = document.createElement("div");
    this.headerSlot.className = "kdoc-section-header";
    this.headerSlot.setAttribute("data-kdoc-chrome-slot", "header");
    this.headerSlot.setAttribute("contenteditable", "false");

    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "kdoc-section-body";

    this.footerSlot = document.createElement("div");
    this.footerSlot.className = "kdoc-section-footer";
    this.footerSlot.setAttribute("data-kdoc-chrome-slot", "footer");
    this.footerSlot.setAttribute("contenteditable", "false");

    this.dom.append(this.headerSlot, this.contentDOM, this.footerSlot);

    registerSectionView(this.view, this);
    this.mountChrome();
  }

  private buildContext(): BlockChromeContext | null {
    const pos = this.safePos();
    if (pos === undefined) return null;
    const permission = resolveBlockPermissionAt(this.view.state, pos);
    const blockId =
      typeof this.node.attrs?.id === "string" ? this.node.attrs.id : "";
    return {
      blockId,
      nodeType: this.node.type.name,
      permission,
      effectiveReadOnly: !permission.edit,
      dom: this.dom,
    };
  }

  private safePos(): number | undefined {
    try {
      const pos = this.getPos();
      return typeof pos === "number" ? pos : undefined;
    } catch {
      return undefined;
    }
  }

  private applyAdapterAttrs(ctx: BlockChromeContext) {
    const nextAttrs = this.adapter?.getBlockAttributes?.(ctx);
    const nextKeys = new Set<string>(nextAttrs ? Object.keys(nextAttrs) : []);
    for (const prevKey of this.appliedAttrKeys) {
      if (!nextKeys.has(prevKey)) {
        this.dom.removeAttribute(prevKey);
      }
    }
    if (nextAttrs) {
      for (const [k, v] of Object.entries(nextAttrs)) {
        this.dom.setAttribute(k, v);
      }
    }
    this.appliedAttrKeys = nextKeys;
  }

  private mountChrome() {
    this.lastVersion = getBlockPermissionVersion(this.view.state);
    if (!this.adapter) {
      this.headerSlot.hidden = true;
      this.footerSlot.hidden = true;
      return;
    }
    const ctx = this.buildContext();
    if (!ctx) {
      this.headerSlot.hidden = true;
      this.footerSlot.hidden = true;
      return;
    }
    this.applyAdapterAttrs(ctx);

    const renderedHeader = this.adapter.renderHeader?.(ctx);
    if (renderedHeader instanceof HTMLElement) {
      this.headerEl = renderedHeader;
      this.headerSlot.replaceChildren(renderedHeader);
      this.headerSlot.hidden = false;
    } else {
      if (this.headerEl) {
        this.adapter.destroyHeader?.(this.headerEl, ctx);
        this.headerEl = null;
      }
      this.headerSlot.replaceChildren();
      this.headerSlot.hidden = true;
    }

    const renderedFooter = this.adapter.renderFooter?.(ctx);
    if (renderedFooter instanceof HTMLElement) {
      this.footerEl = renderedFooter;
      this.footerSlot.replaceChildren(renderedFooter);
      this.footerSlot.hidden = false;
    } else {
      if (this.footerEl) {
        this.adapter.destroyFooter?.(this.footerEl, ctx);
        this.footerEl = null;
      }
      this.footerSlot.replaceChildren();
      this.footerSlot.hidden = true;
    }
  }

  syncChrome() {
    const version = getBlockPermissionVersion(this.view.state);
    this.lastVersion = version;
    if (!this.adapter) return;
    const ctx = this.buildContext();
    if (!ctx) return;
    this.applyAdapterAttrs(ctx);
    if (this.headerEl) {
      this.adapter.updateHeader?.(this.headerEl, ctx);
    }
    if (this.footerEl) {
      this.adapter.updateFooter?.(this.footerEl, ctx);
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false;
    const prevId =
      typeof this.node.attrs?.id === "string" ? this.node.attrs.id : "";
    this.node = node;
    const nextId = typeof node.attrs?.id === "string" ? node.attrs.id : "";
    if (nextId !== prevId) {
      if (nextId) this.dom.setAttribute("data-block-id", nextId);
      else this.dom.removeAttribute("data-block-id");
    }
    if (
      nextId !== prevId ||
      getBlockPermissionVersion(this.view.state) !== this.lastVersion
    ) {
      this.syncChrome();
    }
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target as globalThis.Node | null;
    if (!target) return false;
    return this.headerSlot.contains(target) || this.footerSlot.contains(target);
  }

  ignoreMutation(mutation: { type: string; target: globalThis.Node }): boolean {
    if (mutation.type === "attributes" && mutation.target === this.dom) {
      return true;
    }
    return (
      this.headerSlot.contains(mutation.target) ||
      this.footerSlot.contains(mutation.target)
    );
  }

  destroy() {
    unregisterSectionView(this.view, this);
    if (this.adapter) {
      const ctx = this.buildContext();
      if (this.headerEl) {
        if (ctx) this.adapter.destroyHeader?.(this.headerEl, ctx);
        this.headerEl = null;
      }
      if (this.footerEl) {
        if (ctx) this.adapter.destroyFooter?.(this.footerEl, ctx);
        this.footerEl = null;
      }
    }
  }
}
