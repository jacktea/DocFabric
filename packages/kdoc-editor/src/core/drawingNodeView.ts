// 画板内容块节点视图（drawingBlock）：
// 零私有设计器包依赖，仅通过 KdocPreviewHost.drawings 与宿主通信。
// 常态以 <figure class="kdoc-drawing"><div class="kdoc-drawing-surface"><img ...></div></figure>
// 隔离渲染 SVG；支持编辑/放大/对齐/预设宽幅/下载 SVG/整块批注，只读态隐藏写入口。
// eslint-disable-next-line import/no-internal-modules
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
// eslint-disable-next-line import/no-internal-modules
import type { EditorView } from "@tiptap/pm/view";
import type { EditorHostHooks } from "./extensions.ts";
import type { KdocDrawingPreview, KdocPreviewHostRef } from "./services.ts";

interface NodeViewConstructorProps {
  node: ProseMirrorNode;
  view: EditorView;
  getPos: () => number | undefined;
}

export interface DrawingPreviewRequest {
  blockId: string;
  drawingId: string;
  version: number;
  title?: string;
  src?: string;
}

const STANDARD_WIDTH_PX = 640;
const WIDE_WIDTH_PX = 960;

function drawingIdOf(node: ProseMirrorNode): string {
  return typeof node.attrs?.drawingId === "string" ? node.attrs.drawingId : "";
}

function drawingVersionOf(node: ProseMirrorNode): number {
  const raw = node.attrs?.version;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 ? raw : 1;
}

function drawingTitleOf(node: ProseMirrorNode): string {
  return typeof node.attrs?.title === "string" ? node.attrs.title.trim() : "";
}

function drawingWidthOf(node: ProseMirrorNode): number | null {
  const raw = node.attrs?.width;
  return typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= 2000
    ? raw
    : null;
}

function drawingAlignOf(node: ProseMirrorNode): "left" | "center" | "right" {
  const raw = node.attrs?.align;
  return raw === "left" || raw === "right" ? raw : "center";
}

function widthPresetOf(width: number | null): "standard" | "wide" | "auto" {
  if (width === STANDARD_WIDTH_PX) return "standard";
  if (width === WIDE_WIDTH_PX) return "wide";
  return "auto";
}

export class DrawingBlockNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private view: EditorView;
  private getPos: () => number | undefined;
  private previewHost?: KdocPreviewHostRef;
  private hostHooks?: EditorHostHooks;
  private toolbar: HTMLElement;
  private surface: HTMLElement;
  private caption: HTMLElement;
  private alignButtons: Partial<
    Record<"left" | "center" | "right", HTMLButtonElement>
  > = {};
  private widthButtons: Partial<
    Record<"standard" | "wide" | "auto", HTMLButtonElement>
  > = {};
  private currentSrc: string | null = null;
  private currentRelease: (() => void) | undefined;
  private abortController: AbortController | null = null;
  private generation = 0;
  private destroyed = false;
  private editingInModal = false;

  constructor(
    props: NodeViewConstructorProps,
    previewHost?: KdocPreviewHostRef,
    hostHooks?: EditorHostHooks,
  ) {
    this.node = props.node;
    this.view = props.view;
    this.getPos = props.getPos;
    this.previewHost = previewHost;
    this.hostHooks = hostHooks;

    this.dom = document.createElement("figure");
    this.dom.className = "kdoc-drawing kdoc-drawing-editor";
    this.dom.setAttribute("contenteditable", "false");
    this.dom.setAttribute("data-node", "drawingBlock");
    // The toolbar only exists visually on hover/selection, so focusing the
    // (hidden) toolbar button after closing the workbench silently leaves
    // focus on <body>. The card itself is programmatically focusable and
    // :focus-within reveals its toolbar (P2-T126 S6 focus restoration).
    this.dom.tabIndex = -1;

    this.toolbar = document.createElement("div");
    this.toolbar.className = "kdoc-drawing-toolbar";
    this.toolbar.setAttribute("contenteditable", "false");
    this.toolbar.setAttribute("role", "toolbar");
    this.toolbar.setAttribute("aria-label", "画板操作");
    this.buildToolbar();

    this.surface = document.createElement("div");
    this.surface.className = "kdoc-drawing-surface";
    this.surface.addEventListener("dblclick", (event) => {
      if (!this.view.editable) return;
      event.preventDefault();
      event.stopPropagation();
      void this.openEditor();
    });
    this.surface.addEventListener("click", (event) => {
      if (this.view.editable) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("button")) return;
      if (!this.currentSrc) return;
      event.preventDefault();
      event.stopPropagation();
      this.openPreview();
    });

    this.caption = document.createElement("figcaption");
    this.caption.className = "kdoc-drawing-caption";
    this.caption.hidden = true;

    this.dom.append(this.toolbar, this.surface, this.caption);

    this.dom.addEventListener("start-edit-drawing", () => {
      if (!this.view.editable) return;
      void this.openEditor();
    });

    this.syncAttributes();
    this.showLoading();
    void this.loadPreview();
  }

  private blockId(): string {
    return typeof this.node.attrs?.id === "string" ? this.node.attrs.id : "";
  }

  private createActionButton(
    label: string,
    title: string,
    onClick: () => void,
    extraClass = "",
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = extraClass
      ? `kdoc-drawing-btn ${extraClass}`
      : "kdoc-drawing-btn";
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.addEventListener("mousedown", (event) => event.preventDefault());
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return btn;
  }

  private buildToolbar() {
    this.toolbar.textContent = "";
    this.alignButtons = {};
    this.widthButtons = {};

    if (this.view.editable) {
      const editBtn = this.createActionButton(
        "编辑画板",
        "打开画板工作台编辑",
        () => void this.openEditor(),
        "kdoc-drawing-btn-primary",
      );
      editBtn.setAttribute("data-drawing-action", "edit");
      this.toolbar.appendChild(editBtn);

      const alignGroup = document.createElement("div");
      alignGroup.className = "kdoc-drawing-btn-group";
      alignGroup.setAttribute("role", "group");
      alignGroup.setAttribute("aria-label", "画板对齐");
      for (const [align, text, title] of [
        ["left", "左", "左对齐"],
        ["center", "中", "居中对齐"],
        ["right", "右", "右对齐"],
      ] as const) {
        const btn = this.createActionButton(text, title, () =>
          this.updateDisplayAttrs({
            align: align === "center" ? null : align,
          }),
        );
        btn.setAttribute("data-drawing-align-btn", align);
        this.alignButtons[align] = btn;
        alignGroup.appendChild(btn);
      }
      this.toolbar.appendChild(alignGroup);

      const widthGroup = document.createElement("div");
      widthGroup.className = "kdoc-drawing-btn-group";
      widthGroup.setAttribute("role", "group");
      widthGroup.setAttribute("aria-label", "画板宽幅");
      for (const [preset, text, title, widthVal] of [
        ["standard", "标准", "标准宽度 (640px)", STANDARD_WIDTH_PX],
        ["wide", "加宽", "加宽显示 (960px)", WIDE_WIDTH_PX],
        ["auto", "原始", "原始尺寸", null],
      ] as const) {
        const btn = this.createActionButton(text, title, () =>
          this.updateDisplayAttrs({ width: widthVal }),
        );
        btn.setAttribute("data-drawing-width-btn", preset);
        this.widthButtons[preset] = btn;
        widthGroup.appendChild(btn);
      }
      this.toolbar.appendChild(widthGroup);
    }

    const zoomBtn = this.createActionButton("放大", "放大查看画板", () =>
      this.openPreview(),
    );
    zoomBtn.setAttribute("data-drawing-action", "zoom");
    this.toolbar.appendChild(zoomBtn);

    const downloadBtn = this.createActionButton(
      "下载 SVG",
      "下载当前版本 SVG",
      () => void this.downloadSvg(),
    );
    downloadBtn.setAttribute("data-drawing-action", "download");
    this.toolbar.appendChild(downloadBtn);

    if (this.hostHooks?.onRequestBlockAnnotation) {
      const annotateBtn = this.createActionButton(
        "批注",
        "为画板添加整块批注",
        () => {
          const id = this.blockId();
          if (id) this.hostHooks?.onRequestBlockAnnotation?.(id);
        },
        "kdoc-drawing-annotate",
      );
      annotateBtn.setAttribute("data-drawing-action", "annotate");
      this.toolbar.appendChild(annotateBtn);
    }
  }

  private syncAttributes() {
    const id = this.blockId();
    const drawingId = drawingIdOf(this.node);
    const version = drawingVersionOf(this.node);
    const align = drawingAlignOf(this.node);
    const width = drawingWidthOf(this.node);
    const title = drawingTitleOf(this.node);

    if (id) this.dom.setAttribute("data-block-id", id);
    else this.dom.removeAttribute("data-block-id");

    this.dom.setAttribute("data-drawing-id", drawingId);
    this.dom.setAttribute("data-drawing-version", String(version));
    this.dom.setAttribute("data-drawing-align", align);

    for (const [key, btn] of Object.entries(this.alignButtons)) {
      if (!btn) continue;
      const active = key === align;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("is-active", active);
    }

    const activePreset = widthPresetOf(width);
    for (const [key, btn] of Object.entries(this.widthButtons)) {
      if (!btn) continue;
      const active = key === activePreset;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("is-active", active);
    }

    const img = this.surface.querySelector<HTMLImageElement>(
      "img.kdoc-drawing-img",
    );
    if (img) {
      img.alt = title || "画板";
      img.style.width = width !== null ? `${width}px` : "";
    }

    if (title) {
      this.caption.textContent = title;
      this.caption.hidden = false;
    } else {
      this.caption.textContent = "";
      this.caption.hidden = true;
    }
  }

  private releasePreview() {
    this.abortController?.abort();
    this.abortController = null;
    if (this.currentRelease) {
      try {
        this.currentRelease();
      } catch {
        // ignore cleanup failure
      }
      this.currentRelease = undefined;
    }
    this.currentSrc = null;
  }

  private showLoading() {
    this.dom.setAttribute("data-drawing-state", "loading");
    if (this.surface.querySelector("img.kdoc-drawing-img")) return;
    this.surface.textContent = "";
    const skeleton = document.createElement("div");
    skeleton.className = "kdoc-drawing-skeleton";
    skeleton.setAttribute("role", "status");
    skeleton.setAttribute("aria-label", "正在加载画板…");
    skeleton.textContent = "正在加载画板…";
    this.surface.appendChild(skeleton);
  }

  private showError() {
    this.dom.setAttribute("data-drawing-state", "error");
    this.currentSrc = null;
    this.surface.textContent = "";
    const box = document.createElement("div");
    box.className = "kdoc-drawing-missing";
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", "画板内容不可用");

    const text = document.createElement("span");
    text.textContent = "画板内容不可用";
    box.appendChild(text);

    if (this.view.editable) {
      const retry = this.createActionButton(
        "重试",
        "重新加载画板内容",
        () => {
          this.showLoading();
          void this.loadPreview();
        },
        "kdoc-drawing-retry",
      );
      box.appendChild(retry);
    }

    this.surface.appendChild(box);
  }

  private applyImage(preview: KdocDrawingPreview) {
    this.dom.setAttribute("data-drawing-state", "ready");
    this.currentSrc = preview.src;
    this.currentRelease = preview.release;
    this.surface.textContent = "";

    const img = document.createElement("img");
    img.className = "kdoc-drawing-img";
    img.src = preview.src;
    img.alt = drawingTitleOf(this.node) || preview.title?.trim() || "画板";
    img.loading = "lazy";
    img.decoding = "async";
    img.draggable = false;
    const width = drawingWidthOf(this.node);
    if (width !== null) {
      img.style.width = `${width}px`;
    }
    img.addEventListener("error", () => {
      if (this.destroyed) return;
      this.showError();
    });
    this.surface.appendChild(img);
  }

  private async loadPreview() {
    const drawingId = drawingIdOf(this.node);
    const version = drawingVersionOf(this.node);
    if (!drawingId) {
      this.showError();
      return;
    }

    this.releasePreview();
    const gen = ++this.generation;
    const controller = new AbortController();
    this.abortController = controller;

    const service = this.previewHost?.current?.drawings;
    if (!service) {
      this.showError();
      return;
    }

    try {
      let resolved: KdocDrawingPreview | null = null;
      if (service.getDrawingPreview) {
        resolved = await service.getDrawingPreview(
          drawingId,
          version,
          controller.signal,
        );
      } else {
        const url = service.getRevisionSvgUrl(drawingId, version);
        if (url) resolved = { src: url };
      }

      if (
        this.destroyed ||
        gen !== this.generation ||
        controller.signal.aborted
      ) {
        resolved?.release?.();
        return;
      }

      if (!resolved || !resolved.src) {
        this.showError();
        return;
      }
      this.applyImage(resolved);
    } catch {
      if (
        this.destroyed ||
        gen !== this.generation ||
        controller.signal.aborted
      ) {
        return;
      }
      this.showError();
    }
  }

  private updateDisplayAttrs(patch: {
    align?: "left" | "right" | null;
    width?: number | null;
    version?: number;
    title?: string | null;
  }) {
    if (!this.view.editable) return;
    const pos = this.resolvePos();
    if (pos === null) return;
    const current = this.view.state.doc.nodeAt(pos);
    if (!current || current.type.name !== "drawingBlock") return;
    const nextAttrs = {
      ...current.attrs,
      ...patch,
    };
    const tr = this.view.state.tr.setNodeMarkup(pos, undefined, nextAttrs);
    this.view.dispatch(tr);
  }

  private async openEditor() {
    if (!this.view.editable || this.editingInModal) return;
    const service = this.previewHost?.current?.drawings;
    if (!service?.openDrawingEditor) return;

    const drawingId = drawingIdOf(this.node);
    const version = drawingVersionOf(this.node);
    const title = drawingTitleOf(this.node);
    if (!drawingId) return;

    this.editingInModal = true;
    try {
      const saved = await service.openDrawingEditor({
        mode: "edit",
        blockId: this.blockId() || null,
        drawingId,
        version,
        ...(title ? { title } : {}),
      });
      if (this.destroyed || !saved) return;
      this.updateDisplayAttrs({
        version: saved.version,
        title: saved.title?.trim() ? saved.title.trim() : null,
      });
    } finally {
      this.editingInModal = false;
    }
  }

  private openPreview() {
    const drawingId = drawingIdOf(this.node);
    const version = drawingVersionOf(this.node);
    const title = drawingTitleOf(this.node);
    if (!drawingId) return;
    this.hostHooks?.onPreviewDrawing?.({
      blockId: this.blockId(),
      drawingId,
      version,
      ...(title ? { title } : {}),
      ...(this.currentSrc ? { src: this.currentSrc } : {}),
    });
  }

  private async downloadSvg() {
    const drawingId = drawingIdOf(this.node);
    const version = drawingVersionOf(this.node);
    if (!drawingId || typeof document === "undefined") return;

    const service = this.previewHost?.current?.drawings;
    let href = this.currentSrc;
    let tempRelease: (() => void) | undefined;

    if (!href && service?.getDrawingPreview) {
      const preview = await service
        .getDrawingPreview(drawingId, version)
        .catch(() => null);
      if (preview?.src) {
        href = preview.src;
        tempRelease = preview.release;
      }
    }
    if (!href && service?.getRevisionSvgUrl) {
      href = service.getRevisionSvgUrl(drawingId, version);
    }
    if (!href) return;

    try {
      const title = drawingTitleOf(this.node);
      const safeName = (title || drawingId)
        .replace(/[\\/:*?"<>|]+/g, "-")
        .slice(0, 80);
      const a = document.createElement("a");
      a.href = href;
      a.download = `${safeName}-v${version}.svg`;
      a.rel = "noopener noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      tempRelease?.();
    }
  }

  private resolvePos(): number | null {
    try {
      const pos = this.getPos?.();
      return typeof pos === "number" ? pos : null;
    } catch {
      return null;
    }
  }

  selectNode() {
    this.dom.classList.add("ProseMirror-selectednode", "is-selected");
  }

  deselectNode() {
    this.dom.classList.remove("ProseMirror-selectednode", "is-selected");
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "drawingBlock") return false;
    const prevId = drawingIdOf(this.node);
    const prevVersion = drawingVersionOf(this.node);
    this.node = node;
    this.syncAttributes();
    if (
      drawingIdOf(node) !== prevId ||
      drawingVersionOf(node) !== prevVersion
    ) {
      this.showLoading();
      void this.loadPreview();
    }
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target;
    if (!(target instanceof Node)) return false;
    if (this.toolbar.contains(target)) return true;
    if (target instanceof Element && target.closest("button")) return true;
    return false;
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy() {
    this.destroyed = true;
    this.releasePreview();
  }
}
