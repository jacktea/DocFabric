// 画板内容块节点视图（drawingBlock）：
// 零私有设计器包依赖，仅通过 KdocPreviewHost.drawings 与宿主通信。
// 常态以 <figure class="kdoc-drawing"><div class="kdoc-drawing-frame"><div class="kdoc-drawing-surface-wrap"><div class="kdoc-drawing-surface"><div class="kdoc-drawing-stage"><img ...></div></div></div><figcaption class="kdoc-drawing-caption-wrap">...</figcaption></div></figure>
// 隔离渲染 SVG 预览：
// - 顶部居中浮层工具栏：编辑、下载下拉（下载为图片 / 复制图片到剪贴板 / 下载为 SVG）、添加描述、缩放（缩小/重置/放大/全屏查看）、复制块链接、对齐方式、整块批注；
// - SVG 预览区支持在可视区域内拖拽平移，点击直接进入全屏编辑（只读态打开放大预览）；
// - 支持同图片块的边缘/角点拖拽调整预览块尺寸（一次性 setNodeMarkup 写回 width，支持一步撤销）；
// - 底部正中央展示与行内编辑画板描述（title），只读态隐藏所有写入口。
// eslint-disable-next-line import/no-internal-modules
import { closeHistory } from "@tiptap/pm/history";
// eslint-disable-next-line import/no-internal-modules
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
// eslint-disable-next-line import/no-internal-modules
import { TextSelection } from "@tiptap/pm/state";
// eslint-disable-next-line import/no-internal-modules
import type { EditorView } from "@tiptap/pm/view";
import {
  EDITOR_VISIBILITY_SYNC_EVENT,
  isDomNodeVisibleInEditor,
} from "./domVisibility.ts";
import {
  isBlockEditableInView,
  subscribeBlockPermissionSync,
} from "./blockPermission.ts";
import { isEventInsideNode } from "./domRoot.ts";
import type { EditorHostHooks } from "./extensions.ts";
import {
  IMAGE_MAX_PX,
  clampImageSize,
  resizeFromCornerDrag,
} from "./imageResize.ts";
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

type DrawingResizeHandle = "nw" | "ne" | "sw" | "se" | "w" | "e" | "s";

const RESIZE_HANDLES: readonly DrawingResizeHandle[] = [
  "nw",
  "ne",
  "sw",
  "se",
  "w",
  "e",
  "s",
];
const DRAWING_MIN_PX = 160;
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;
const MAX_TITLE_LENGTH = 200;
const DRAG_PAN_THRESHOLD_PX = 4;

const SVG_ICONS = {
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  download:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  chevronDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
  caption:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M9.5 14.5 14 10l2 2-4.5 4.5H9.5v-2Z"/></svg>',
  zoomOut:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
  zoomIn:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
  maximize:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
  link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
  alignCenter:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="10" x2="6" y2="10"/><line x1="21" y1="6" x2="3" y2="6"/><line x1="21" y1="14" x2="3" y2="14"/><line x1="18" y1="18" x2="6" y2="18"/></svg>',
  alignLeft:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="17" y1="10" x2="3" y2="10"/><line x1="21" y1="6" x2="3" y2="6"/><line x1="21" y1="14" x2="3" y2="14"/><line x1="17" y1="18" x2="3" y2="18"/></svg>',
  alignRight:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="21" y1="10" x2="7" y2="10"/><line x1="21" y1="6" x2="3" y2="6"/><line x1="21" y1="14" x2="3" y2="14"/><line x1="21" y1="18" x2="7" y2="18"/></svg>',
  comment:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4H5a2 2 0 0 0-2 2v14l4-4h12a2 2 0 0 0 2-2v-2"/><path d="M18 3v6"/><path d="M15 6h6"/><path d="M7 8h6"/><path d="M7 12h4"/></svg>',
  image:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-4.35-4.35a1.5 1.5 0 0 0-2.12 0L5 20"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  fileCode:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="m10 13-2 2 2 2"/><path d="m14 17 2-2-2-2"/></svg>',
} as const;

type IconName = keyof typeof SVG_ICONS;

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
    raw <= IMAGE_MAX_PX
    ? raw
    : null;
}

function drawingAlignOf(node: ProseMirrorNode): "left" | "center" | "right" {
  const raw = node.attrs?.align;
  return raw === "left" || raw === "right" ? raw : "center";
}

function createIconSpan(name: IconName): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "kdoc-drawing-icon";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = SVG_ICONS[name];
  return span;
}

function safeFileName(title: string, drawingId: string): string {
  return (title || drawingId || "drawing")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .slice(0, 80);
}

async function rasterizeSvgUrlToPngBlob(
  src: string,
  loadedImg: HTMLImageElement | null,
): Promise<Blob | null> {
  if (typeof document === "undefined") return null;
  const loadImage = (): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
      if (
        loadedImg &&
        loadedImg.src === src &&
        loadedImg.complete &&
        loadedImg.naturalWidth > 0 &&
        loadedImg.naturalHeight > 0
      ) {
        resolve(loadedImg);
        return;
      }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("SVG rasterization load failed"));
      img.src = src;
    });

  try {
    const img = await loadImage();
    const rawW = img.naturalWidth || 800;
    const rawH = img.naturalHeight || 600;
    const maxDim = Math.max(rawW, rawH, 1);
    const scale = Math.min(2, 2400 / maxDim);
    const width = Math.max(1, Math.round(rawW * scale));
    const height = Math.max(1, Math.round(rawH * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return await new Promise<Blob | null>((resolve) => {
      if (typeof canvas.toBlob !== "function") {
        resolve(null);
        return;
      }
      canvas.toBlob((blob) => resolve(blob), "image/png");
    });
  } catch {
    return null;
  }
}

export interface DrawingToolbarPlacementResult {
  placement: "above" | "below" | "inside";
  pinnedTop: number | null;
}

export function computeDrawingToolbarPlacement(input: {
  wrapTop: number;
  wrapBottom: number;
  wrapHeight: number;
  toolbarHeight: number;
  viewTop: number;
  viewBottom: number;
}): DrawingToolbarPlacementResult {
  const height = Math.max(28, input.toolbarHeight || 36);
  const gap = 8;
  const aboveTop = input.wrapTop - height - gap;
  const belowBottom = input.wrapBottom + gap + height;
  if (aboveTop >= input.viewTop) {
    return { placement: "above", pinnedTop: null };
  }
  if (belowBottom <= input.viewBottom) {
    return { placement: "below", pinnedTop: null };
  }
  const maxInsideTop = Math.max(gap, input.wrapHeight - height - gap);
  const pinnedTop = Math.max(
    gap,
    Math.min(maxInsideTop, Math.round(input.viewTop - input.wrapTop + gap)),
  );
  return { placement: "inside", pinnedTop };
}

function findDrawingScrollParent(el: HTMLElement | null): HTMLElement | null {
  if (typeof window === "undefined") return null;
  let cur = el?.parentElement ?? null;
  while (cur) {
    const overflowY = window.getComputedStyle(cur).overflowY;
    if (
      (overflowY === "auto" ||
        overflowY === "scroll" ||
        overflowY === "overlay") &&
      cur.scrollHeight > cur.clientHeight
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

export class DrawingBlockNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private view: EditorView;
  private getPos: () => number | undefined;
  private previewHost?: KdocPreviewHostRef;
  private hostHooks?: EditorHostHooks;
  private frame: HTMLElement;
  private surfaceWrap: HTMLElement;
  private toolbar: HTMLElement;
  private surface: HTMLElement;
  private stage: HTMLElement;
  private captionContainer: HTMLElement;
  private resizeHandles: HTMLSpanElement[] = [];
  private alignButtons: Partial<
    Record<"left" | "center" | "right", HTMLButtonElement>
  > = {};
  private zoomResetBtn: HTMLButtonElement | null = null;
  private zoomInBtn: HTMLButtonElement | null = null;
  private zoomOutBtn: HTMLButtonElement | null = null;
  private copyLinkBtn: HTMLButtonElement | null = null;
  private downloadTriggerBtn: HTMLButtonElement | null = null;
  private downloadMenu: HTMLElement | null = null;
  private alignTriggerBtn: HTMLButtonElement | null = null;
  private alignMenu: HTMLElement | null = null;
  private openMenuKind: "download" | "align" | null = null;
  private currentSrc: string | null = null;
  private currentRelease: (() => void) | undefined;
  private abortController: AbortController | null = null;
  private generation = 0;
  private destroyed = false;
  private editingInModal = false;
  private isEditingCaption = false;
  private lastCanEdit = true;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private suppressNextClick = false;
  private clickResetTimer: number | null = null;
  private copyResetTimer: number | null = null;
  private naturalRatio: number | null = null;
  private onDocPointerDown: ((e: PointerEvent) => void) | null = null;
  private onDocKeyDown: ((e: KeyboardEvent) => void) | null = null;
  private onVisibilitySync: (() => void) | null = null;
  private isHovered = false;
  private placementRaf = 0;
  private onScrollOrResize: (() => void) | null = null;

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

    this.frame = document.createElement("div");
    this.frame.className = "kdoc-drawing-frame";

    this.surfaceWrap = document.createElement("div");
    this.surfaceWrap.className = "kdoc-drawing-surface-wrap";

    this.toolbar = document.createElement("div");
    this.toolbar.className = "kdoc-drawing-toolbar";
    this.toolbar.setAttribute("contenteditable", "false");
    this.toolbar.setAttribute("role", "toolbar");
    this.toolbar.setAttribute("aria-label", "画板操作");

    this.surface = document.createElement("div");
    this.surface.className = "kdoc-drawing-surface";
    this.stage = document.createElement("div");
    this.stage.className = "kdoc-drawing-stage";
    this.surface.appendChild(this.stage);

    this.bindSurfaceInteractions();

    this.captionContainer = document.createElement("figcaption");
    this.captionContainer.className = "kdoc-drawing-caption-wrap";

    this.surfaceWrap.append(this.toolbar, this.surface);
    this.frame.append(this.surfaceWrap, this.captionContainer);
    this.dom.append(this.frame);

    this.lastCanEdit = this.canEdit();
    this.buildToolbar();
    this.mountResizeHandles();

    this.surfaceWrap.addEventListener("mouseenter", () => {
      this.isHovered = true;
      this.updateToolbarPlacement();
    });
    this.surfaceWrap.addEventListener("mouseleave", () => {
      this.isHovered = false;
    });
    if (typeof document !== "undefined" && typeof window !== "undefined") {
      this.onScrollOrResize = () => {
        if (this.destroyed || this.placementRaf) return;
        const active =
          this.isHovered ||
          this.dom.classList.contains("ProseMirror-selectednode") ||
          this.dom.classList.contains("is-menu-open") ||
          (typeof this.dom.matches === "function" &&
            this.dom.matches(":focus-within"));
        if (!active) return;
        const raf =
          typeof window.requestAnimationFrame === "function"
            ? window.requestAnimationFrame.bind(window)
            : (cb: FrameRequestCallback) =>
                window.setTimeout(() => cb(Date.now()), 0);
        this.placementRaf = raf(() => {
          this.placementRaf = 0;
          if (!this.destroyed) {
            this.updateToolbarPlacement();
          }
        });
      };
      document.addEventListener("scroll", this.onScrollOrResize, {
        capture: true,
        passive: true,
      });
      window.addEventListener("resize", this.onScrollOrResize);
    }
    this.dom.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || event.target !== this.dom) return;
      event.preventDefault();
      if (!this.canEdit()) return;
      this.placeCursorNearBlock(event.clientX);
    });
    this.dom.addEventListener("focusin", () => {
      this.updateToolbarPlacement();
    });
    this.dom.addEventListener("start-edit-drawing", () => {
      if (!this.canEdit()) return;
      void this.openEditor();
    });
    this.dom.addEventListener("start-edit-caption", () => {
      if (!this.canEdit()) return;
      this.startEditCaption();
    });

    this.syncAttributes();
    this.renderCaption();
    this.showLoading();
    void this.loadPreview();

    if (
      this.view?.dom &&
      typeof this.view.dom.addEventListener === "function"
    ) {
      this.onVisibilitySync = () => {
        if (
          this.view.dom.isConnected &&
          !isDomNodeVisibleInEditor(this.dom, this.view.dom)
        ) {
          this.closeMenus();
        }
      };
      this.view.dom.addEventListener(
        EDITOR_VISIBILITY_SYNC_EVENT,
        this.onVisibilitySync,
      );
    }
    this.unsubscribePerm = subscribeBlockPermissionSync(this.view, () => {
      this.syncEditControls();
    });
  }

  private syncEditControls() {
    const canEdit = this.canEdit();
    if (canEdit === this.lastCanEdit) return;
    this.lastCanEdit = canEdit;
    if (!canEdit) {
      this.isEditingCaption = false;
      this.closeMenus();
      this.removeResizeHandles();
    } else {
      this.mountResizeHandles();
    }
    this.buildToolbar();
    if (!this.isEditingCaption) {
      this.renderCaption();
    }
  }

  private unsubscribePerm: () => void = () => {};

  private canEdit(): boolean {
    return isBlockEditableInView(this.view, this.getPos, this.blockId());
  }

  private blockId(): string {
    return typeof this.node.attrs?.id === "string" ? this.node.attrs.id : "";
  }

  private bindSurfaceInteractions() {
    this.surface.addEventListener("dragstart", (event) => {
      event.preventDefault();
    });

    this.surface.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest("button") ||
        target?.closest(".kdoc-drawing-resize-handle")
      ) {
        return;
      }
      if (!this.currentSrc) return;

      const startX = event.clientX;
      const startY = event.clientY;
      const startPanX = this.panX;
      const startPanY = this.panY;
      let moved = false;

      const onMove = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (!moved && Math.hypot(dx, dy) > DRAG_PAN_THRESHOLD_PX) {
          moved = true;
          this.surface.classList.add("is-panning");
        }
        if (!moved) return;
        const clamped = this.clampPan(startPanX + dx, startPanY + dy);
        this.panX = clamped.x;
        this.panY = clamped.y;
        this.applyStageTransform();
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointercancel", onCancel);
        this.surface.classList.remove("is-panning");
        if (moved) {
          this.suppressNextClick = true;
          if (this.clickResetTimer !== null) {
            window.clearTimeout(this.clickResetTimer);
          }
          this.clickResetTimer = window.setTimeout(() => {
            this.suppressNextClick = false;
            this.clickResetTimer = null;
          }, 80);
        }
      };

      const onCancel = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        this.surface.classList.remove("is-panning");
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp, { once: true });
      window.addEventListener("pointercancel", onCancel, { once: true });
    });

    this.surface.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest("button") ||
        target?.closest(".kdoc-drawing-resize-handle")
      ) {
        return;
      }
      if (this.suppressNextClick) {
        this.suppressNextClick = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (this.canEdit()) {
        event.preventDefault();
        event.stopPropagation();
        void this.openEditor();
        return;
      }
      if (!this.currentSrc) return;
      event.preventDefault();
      event.stopPropagation();
      this.openPreview();
    });
  }

  private createToolbarButton(options: {
    icon?: IconName;
    label?: string;
    title: string;
    extraClass?: string;
    onClick: () => void;
  }): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = options.extraClass
      ? `kdoc-drawing-btn ${options.extraClass}`
      : "kdoc-drawing-btn";
    btn.title = options.title;
    btn.setAttribute("aria-label", options.title);
    if (options.icon) {
      btn.appendChild(createIconSpan(options.icon));
    }
    if (options.label) {
      const text = document.createElement("span");
      text.className = "kdoc-drawing-btn-label";
      text.textContent = options.label;
      btn.appendChild(text);
    }
    btn.addEventListener("mousedown", (event) => event.preventDefault());
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      options.onClick();
    });
    return btn;
  }

  private createDivider(): HTMLSpanElement {
    const sep = document.createElement("span");
    sep.className = "kdoc-drawing-toolbar-sep";
    sep.setAttribute("aria-hidden", "true");
    return sep;
  }

  private closeMenus() {
    this.openMenuKind = null;
    this.dom.classList.remove("is-menu-open");
    if (this.downloadMenu) this.downloadMenu.hidden = true;
    if (this.alignMenu) this.alignMenu.hidden = true;
    this.downloadTriggerBtn?.setAttribute("aria-expanded", "false");
    this.alignTriggerBtn?.setAttribute("aria-expanded", "false");
    if (this.onDocPointerDown) {
      document.removeEventListener("pointerdown", this.onDocPointerDown, true);
      this.onDocPointerDown = null;
    }
    if (this.onDocKeyDown) {
      document.removeEventListener("keydown", this.onDocKeyDown, true);
      this.onDocKeyDown = null;
    }
  }

  private toggleMenu(kind: "download" | "align") {
    if (
      this.view?.dom?.isConnected &&
      !isDomNodeVisibleInEditor(this.dom, this.view.dom)
    ) {
      this.closeMenus();
      return;
    }
    const next = this.openMenuKind === kind ? null : kind;
    this.closeMenus();
    if (!next) return;
    this.openMenuKind = next;
    this.dom.classList.add("is-menu-open");
    if (next === "download" && this.downloadMenu) {
      this.downloadMenu.hidden = false;
      this.downloadTriggerBtn?.setAttribute("aria-expanded", "true");
    }
    if (next === "align" && this.alignMenu) {
      this.alignMenu.hidden = false;
      this.alignTriggerBtn?.setAttribute("aria-expanded", "true");
    }
    this.onDocPointerDown = (event: PointerEvent) => {
      if (isEventInsideNode(event, this.toolbar)) return;
      this.closeMenus();
    };
    this.onDocKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        this.closeMenus();
      }
    };
    document.addEventListener("pointerdown", this.onDocPointerDown, true);
    document.addEventListener("keydown", this.onDocKeyDown, true);
  }

  private buildToolbar() {
    this.toolbar.textContent = "";
    this.alignButtons = {};
    this.downloadMenu = null;
    this.alignMenu = null;
    this.downloadTriggerBtn = null;
    this.alignTriggerBtn = null;
    this.zoomResetBtn = null;
    this.zoomInBtn = null;
    this.zoomOutBtn = null;
    this.copyLinkBtn = null;

    if (this.canEdit()) {
      const editBtn = this.createToolbarButton({
        icon: "edit",
        label: "编辑",
        title: "进入画板编辑",
        extraClass: "kdoc-drawing-btn-edit",
        onClick: () => {
          this.closeMenus();
          void this.openEditor();
        },
      });
      editBtn.setAttribute("data-drawing-action", "edit");
      this.toolbar.appendChild(editBtn);
    }

    // 下载下拉菜单：下载为图片 / 复制图片到剪贴板 / 下载为 SVG
    const downloadWrap = document.createElement("div");
    downloadWrap.className = "kdoc-drawing-dropdown";

    const downloadTrigger = this.createToolbarButton({
      icon: "download",
      title: "下载或复制画板图片",
      extraClass: "kdoc-drawing-dropdown-trigger",
      onClick: () => this.toggleMenu("download"),
    });
    downloadTrigger.appendChild(createIconSpan("chevronDown"));
    downloadTrigger.setAttribute("data-drawing-action", "download");
    downloadTrigger.setAttribute("aria-haspopup", "menu");
    downloadTrigger.setAttribute("aria-expanded", "false");
    this.downloadTriggerBtn = downloadTrigger;

    const downloadMenu = document.createElement("div");
    downloadMenu.className = "kdoc-drawing-dropdown-menu";
    downloadMenu.setAttribute("role", "menu");
    downloadMenu.hidden = true;

    const createMenuItem = (
      icon: IconName,
      label: string,
      actionAttr: string,
      onSelect: () => void,
    ) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "kdoc-drawing-menu-item";
      item.setAttribute("role", "menuitem");
      item.setAttribute("data-drawing-download", actionAttr);
      item.appendChild(createIconSpan(icon));
      const span = document.createElement("span");
      span.textContent = label;
      item.appendChild(span);
      item.addEventListener("mousedown", (event) => event.preventDefault());
      item.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.closeMenus();
        onSelect();
      });
      return item;
    };

    downloadMenu.append(
      createMenuItem("image", "下载为图片", "png", () => {
        void this.downloadPng();
      }),
      createMenuItem("copy", "复制图片到剪贴板", "copy-image", () => {
        void this.copyImageToClipboard();
      }),
      createMenuItem("fileCode", "下载为 SVG", "svg", () => {
        void this.downloadSvg();
      }),
    );
    this.downloadMenu = downloadMenu;
    downloadWrap.append(downloadTrigger, downloadMenu);
    this.toolbar.appendChild(downloadWrap);

    if (this.canEdit()) {
      const captionBtn = this.createToolbarButton({
        icon: "caption",
        title: "添加描述",
        onClick: () => {
          this.closeMenus();
          this.startEditCaption();
        },
      });
      captionBtn.setAttribute("data-drawing-action", "caption");
      this.toolbar.appendChild(captionBtn);
    }

    this.toolbar.appendChild(this.createDivider());

    // 缩放控制：缩小 / 百分比重置 / 放大 / 全屏放大查看
    const zoomOutBtn = this.createToolbarButton({
      icon: "zoomOut",
      title: "缩小预览",
      extraClass: "kdoc-drawing-btn-icon",
      onClick: () => this.stepZoom(-1),
    });
    zoomOutBtn.setAttribute("data-drawing-action", "zoom-out");
    this.zoomOutBtn = zoomOutBtn;

    const zoomResetBtn = this.createToolbarButton({
      label: "100%",
      title: "重置预览缩放与位置",
      extraClass: "kdoc-drawing-zoom-label",
      onClick: () => this.resetViewTransform(),
    });
    zoomResetBtn.setAttribute("data-drawing-action", "zoom-reset");
    this.zoomResetBtn = zoomResetBtn;

    const zoomInBtn = this.createToolbarButton({
      icon: "zoomIn",
      title: "放大预览",
      extraClass: "kdoc-drawing-btn-icon",
      onClick: () => this.stepZoom(1),
    });
    zoomInBtn.setAttribute("data-drawing-action", "zoom-in");
    this.zoomInBtn = zoomInBtn;

    const lightboxBtn = this.createToolbarButton({
      icon: "maximize",
      title: "全屏放大查看",
      extraClass: "kdoc-drawing-btn-icon",
      onClick: () => {
        this.closeMenus();
        this.openPreview();
      },
    });
    lightboxBtn.setAttribute("data-drawing-action", "zoom");

    this.toolbar.append(zoomOutBtn, zoomResetBtn, zoomInBtn, lightboxBtn);
    this.toolbar.appendChild(this.createDivider());

    const copyLinkBtn = this.createToolbarButton({
      icon: "link",
      title: "复制块链接",
      extraClass: "kdoc-drawing-btn-icon",
      onClick: () => {
        this.closeMenus();
        this.copyBlockLink();
      },
    });
    copyLinkBtn.setAttribute("data-drawing-action", "copy-link");
    this.copyLinkBtn = copyLinkBtn;
    this.toolbar.appendChild(copyLinkBtn);

    if (this.canEdit()) {
      const alignWrap = document.createElement("div");
      alignWrap.className = "kdoc-drawing-dropdown";

      const alignTrigger = this.createToolbarButton({
        icon: "alignCenter",
        title: "对齐方式",
        extraClass: "kdoc-drawing-btn-icon",
        onClick: () => this.toggleMenu("align"),
      });
      alignTrigger.setAttribute("data-drawing-action", "align");
      alignTrigger.setAttribute("aria-haspopup", "menu");
      alignTrigger.setAttribute("aria-expanded", "false");
      this.alignTriggerBtn = alignTrigger;

      const alignMenu = document.createElement("div");
      alignMenu.className =
        "kdoc-drawing-dropdown-menu kdoc-drawing-align-menu";
      alignMenu.setAttribute("role", "menu");
      alignMenu.hidden = true;

      for (const [align, icon, label] of [
        ["left", "alignLeft", "左对齐"],
        ["center", "alignCenter", "居中对齐"],
        ["right", "alignRight", "右对齐"],
      ] as const) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "kdoc-drawing-menu-item";
        btn.setAttribute("role", "menuitemradio");
        btn.setAttribute("data-drawing-align-btn", align);
        btn.appendChild(createIconSpan(icon));
        const span = document.createElement("span");
        span.textContent = label;
        btn.appendChild(span);
        btn.addEventListener("mousedown", (event) => event.preventDefault());
        btn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.closeMenus();
          this.updateDisplayAttrs({
            align: align === "center" ? null : align,
          });
        });
        this.alignButtons[align] = btn;
        alignMenu.appendChild(btn);
      }

      this.alignMenu = alignMenu;
      alignWrap.append(alignTrigger, alignMenu);
      this.toolbar.appendChild(alignWrap);
    }

    if (this.hostHooks?.onRequestBlockAnnotation) {
      const annotateBtn = this.createToolbarButton({
        icon: "comment",
        title: "添加批注",
        extraClass: "kdoc-drawing-btn-icon kdoc-drawing-annotate",
        onClick: () => {
          this.closeMenus();
          const id = this.blockId();
          if (id) this.hostHooks?.onRequestBlockAnnotation?.(id);
        },
      });
      annotateBtn.setAttribute("data-drawing-action", "annotate");
      this.toolbar.appendChild(annotateBtn);
    }

    this.syncZoomControls();
  }

  private updateToolbarPlacement() {
    if (typeof window === "undefined") return;
    if (
      this.view?.dom?.isConnected &&
      !isDomNodeVisibleInEditor(this.dom, this.view.dom)
    ) {
      this.closeMenus();
      return;
    }
    const wrapRect = this.surfaceWrap.getBoundingClientRect();
    const scrollContainer =
      this.dom.closest<HTMLElement>(".editor-canvas") ??
      findDrawingScrollParent(this.dom);
    const boundsRect = scrollContainer?.getBoundingClientRect();
    const shell = this.dom.closest<HTMLElement>("[data-kdoc-editor]");
    const classicToolbar = shell?.querySelector<HTMLElement>(
      ".kdoc-classic-toolbar",
    );
    const toolbarBottom = classicToolbar
      ? classicToolbar.getBoundingClientRect().bottom
      : 0;
    const viewTop = Math.min(
      Math.max(boundsRect ? boundsRect.top : 0, toolbarBottom, 0),
      window.innerHeight,
    );
    const viewBottom = Math.min(
      boundsRect ? boundsRect.bottom : window.innerHeight,
      window.innerHeight,
    );
    const toolbarHeight =
      this.toolbar.offsetHeight ||
      this.toolbar.getBoundingClientRect().height ||
      36;
    const { placement, pinnedTop } = computeDrawingToolbarPlacement({
      wrapTop: wrapRect.top,
      wrapBottom: wrapRect.bottom,
      wrapHeight: wrapRect.height,
      toolbarHeight,
      viewTop,
      viewBottom,
    });
    this.toolbar.dataset.placement = placement;
    this.toolbar.classList.toggle("is-toolbar-below", placement === "below");
    this.toolbar.classList.toggle("is-toolbar-inside", placement === "inside");
    this.toolbar.style.top =
      placement === "inside" && pinnedTop !== null ? `${pinnedTop}px` : "";
  }

  private mountResizeHandles() {
    this.removeResizeHandles();
    if (!this.canEdit()) return;
    for (const handleKind of RESIZE_HANDLES) {
      const handle = document.createElement("span");
      handle.className = `kdoc-drawing-resize-handle kdoc-drawing-resize-handle-${handleKind}`;
      handle.setAttribute("data-drawing-resize-handle", handleKind);
      handle.setAttribute("role", "presentation");
      handle.title = "拖拽调整画板预览尺寸";
      handle.addEventListener("pointerdown", (e) =>
        this.onResizeStart(e, handleKind),
      );
      this.surfaceWrap.appendChild(handle);
      this.resizeHandles.push(handle);
    }
  }

  private removeResizeHandles() {
    for (const handle of this.resizeHandles) {
      handle.remove();
    }
    this.resizeHandles = [];
  }

  private containerMaxWidth(): number {
    const raw =
      this.dom.clientWidth || this.dom.parentElement?.clientWidth || 800;
    const width = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 800;
    return Math.min(IMAGE_MAX_PX, Math.max(DRAWING_MIN_PX, width));
  }

  private clampDrawingWidth(value: number): number {
    return Math.max(
      DRAWING_MIN_PX,
      clampImageSize(value, this.containerMaxWidth()),
    );
  }

  private onResizeStart(event: PointerEvent, handleKind: DrawingResizeHandle) {
    if (!this.canEdit() || event.button !== 0) return;
    const pos = this.resolvePos();
    if (pos === null) return;
    event.preventDefault();
    event.stopPropagation();

    const surfaceRect = this.surface.getBoundingClientRect();
    const startWidth =
      (surfaceRect.width > 0 ? surfaceRect.width : null) ??
      drawingWidthOf(this.node) ??
      this.containerMaxWidth();
    const startHeight =
      surfaceRect.height > 0 ? surfaceRect.height : startWidth * (9 / 16);
    const ratio =
      this.naturalRatio ??
      (startHeight > 0 ? startWidth / startHeight : 16 / 9);
    const maxAllowed = this.containerMaxWidth();
    const startX = event.clientX;
    const startY = event.clientY;
    let nextWidth = Math.round(startWidth);

    this.dom.classList.add("is-resizing");

    const onMove = (moveEvent: PointerEvent) => {
      if (handleKind === "s") {
        const deltaY = moveEvent.clientY - startY;
        const deltaWidth = deltaY * ratio;
        nextWidth = this.clampDrawingWidth(startWidth + deltaWidth);
      } else {
        const corner =
          handleKind === "w" ? "nw" : handleKind === "e" ? "ne" : handleKind;
        const resized = resizeFromCornerDrag(
          corner,
          startWidth,
          moveEvent.clientX - startX,
          ratio,
          maxAllowed,
        );
        nextWidth = Math.max(DRAWING_MIN_PX, resized.width);
      }
      this.applySurfaceDimensions(nextWidth);
      const clamped = this.clampPan(this.panX, this.panY);
      this.panX = clamped.x;
      this.panY = clamped.y;
      this.applyStageTransform();
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointercancel", onCancel);
      this.dom.classList.remove("is-resizing");
      this.updateDisplayAttrs({ width: nextWidth });
    };

    const onCancel = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      this.dom.classList.remove("is-resizing");
      this.applySurfaceDimensions(drawingWidthOf(this.node));
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", onCancel, { once: true });
  }

  private applySurfaceDimensions(width: number | null) {
    if (width !== null) {
      this.frame.style.width = `${width}px`;
      this.surface.style.width = "100%";
      this.surface.style.minHeight = "100px";
      if (this.naturalRatio && Number.isFinite(this.naturalRatio)) {
        const clampedRatio = Math.min(3, Math.max(0.6, this.naturalRatio));
        this.surface.style.aspectRatio = `${clampedRatio}`;
      } else {
        this.surface.style.aspectRatio = "";
      }
    } else {
      this.frame.style.width = "";
      this.surface.style.width = "";
      this.surface.style.minHeight = "";
      this.surface.style.aspectRatio = "";
    }
  }

  private stepZoom(direction: -1 | 1) {
    let bestIdx = 0;
    let minDiff = Number.POSITIVE_INFINITY;
    ZOOM_STEPS.forEach((step, idx) => {
      const diff = Math.abs(step - this.zoom);
      if (diff < minDiff) {
        minDiff = diff;
        bestIdx = idx;
      }
    });
    const nextIdx = Math.min(
      ZOOM_STEPS.length - 1,
      Math.max(0, bestIdx + direction),
    );
    this.zoom = ZOOM_STEPS[nextIdx] ?? 1;
    const clamped = this.clampPan(this.panX, this.panY);
    this.panX = clamped.x;
    this.panY = clamped.y;
    this.applyStageTransform();
    this.syncZoomControls();
  }

  private resetViewTransform() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.applyStageTransform();
    this.syncZoomControls();
  }

  private syncZoomControls() {
    if (this.zoomResetBtn) {
      const label = this.zoomResetBtn.querySelector(".kdoc-drawing-btn-label");
      const pct = `${Math.round(this.zoom * 100)}%`;
      if (label) label.textContent = pct;
      else this.zoomResetBtn.textContent = pct;
    }
    if (this.zoomOutBtn) {
      this.zoomOutBtn.disabled = this.zoom <= ZOOM_STEPS[0];
    }
    if (this.zoomInBtn) {
      this.zoomInBtn.disabled = this.zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1];
    }
  }

  private clampPan(
    candidateX: number,
    candidateY: number,
  ): { x: number; y: number } {
    const surfaceRect = this.surface.getBoundingClientRect();
    const img = this.stage.querySelector<HTMLImageElement>(
      "img.kdoc-drawing-img",
    );
    const baseW = img?.offsetWidth || surfaceRect.width;
    const baseH = img?.offsetHeight || surfaceRect.height;

    if (surfaceRect.width <= 0 || surfaceRect.height <= 0) {
      return {
        x: Math.max(-240, Math.min(240, Math.round(candidateX))),
        y: Math.max(-240, Math.min(240, Math.round(candidateY))),
      };
    }

    const scaledW = baseW * this.zoom;
    const scaledH = baseH * this.zoom;
    const limitX =
      scaledW <= surfaceRect.width
        ? Math.max(0, (surfaceRect.width - scaledW) / 2)
        : (scaledW - surfaceRect.width) / 2 + 24;
    const limitY =
      scaledH <= surfaceRect.height
        ? Math.max(0, (surfaceRect.height - scaledH) / 2)
        : (scaledH - surfaceRect.height) / 2 + 24;

    return {
      x: Math.max(-limitX, Math.min(limitX, Math.round(candidateX))),
      y: Math.max(-limitY, Math.min(limitY, Math.round(candidateY))),
    };
  }

  private applyStageTransform() {
    const img = this.stage.querySelector<HTMLImageElement>(
      "img.kdoc-drawing-img",
    );
    if (!img) return;
    if (this.panX === 0 && this.panY === 0 && this.zoom === 1) {
      img.style.transform = "";
    } else {
      img.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
    }
  }

  private startEditCaption() {
    if (!this.canEdit() || this.isEditingCaption) return;
    this.isEditingCaption = true;
    this.dom.classList.add("is-editing-caption");
    this.renderCaption();
  }

  private renderCaption() {
    const title = drawingTitleOf(this.node);
    this.captionContainer.textContent = "";

    if (this.isEditingCaption && this.canEdit()) {
      const input = document.createElement("input");
      input.className = "kdoc-drawing-caption-input";
      input.placeholder = "输入画板描述...";
      input.value = title;
      input.maxLength = MAX_TITLE_LENGTH;
      input.setAttribute("aria-label", "画板描述");
      let committed = false;

      const save = () => {
        if (committed) return;
        committed = true;
        const nextVal = input.value.trim().slice(0, MAX_TITLE_LENGTH);
        this.isEditingCaption = false;
        this.dom.classList.remove("is-editing-caption");
        this.updateDisplayAttrs({
          title: nextVal === "" ? null : nextVal,
        });
        this.renderCaption();
      };

      const stopProp = (e: Event) => e.stopPropagation();
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          save();
        } else if (e.key === "Escape") {
          e.preventDefault();
          committed = true;
          this.isEditingCaption = false;
          this.dom.classList.remove("is-editing-caption");
          this.renderCaption();
        }
      });
      input.addEventListener("keyup", stopProp);
      input.addEventListener("keypress", stopProp);
      input.addEventListener("input", stopProp);
      input.addEventListener("beforeinput", stopProp);
      input.addEventListener("compositionstart", stopProp);
      input.addEventListener("compositionend", stopProp);
      input.addEventListener("mousedown", stopProp);
      input.addEventListener("pointerdown", stopProp);
      input.addEventListener("click", stopProp);
      input.addEventListener("blur", save);

      this.captionContainer.appendChild(input);
      setTimeout(() => {
        if (input.isConnected) {
          input.focus();
          input.select();
        }
      }, 0);
      return;
    }

    if (title) {
      const span = document.createElement("span");
      span.className = "kdoc-drawing-caption-text";
      span.textContent = title;
      if (this.canEdit()) {
        span.title = "点击编辑描述";
        span.addEventListener("click", (e) => {
          e.stopPropagation();
          this.startEditCaption();
        });
      }
      this.captionContainer.appendChild(span);
      return;
    }

    if (
      this.canEdit() &&
      this.dom.classList.contains("ProseMirror-selectednode")
    ) {
      const span = document.createElement("span");
      span.className =
        "kdoc-drawing-caption-text kdoc-drawing-caption-placeholder";
      span.textContent = "添加描述";
      span.title = "点击添加画板描述";
      span.addEventListener("click", (e) => {
        e.stopPropagation();
        this.startEditCaption();
      });
      this.captionContainer.appendChild(span);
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
      btn.setAttribute("aria-checked", active ? "true" : "false");
      btn.classList.toggle("is-active", active);
    }
    if (this.alignTriggerBtn) {
      const iconName: IconName =
        align === "left"
          ? "alignLeft"
          : align === "right"
            ? "alignRight"
            : "alignCenter";
      const iconEl = this.alignTriggerBtn.querySelector(".kdoc-drawing-icon");
      if (iconEl) iconEl.innerHTML = SVG_ICONS[iconName];
    }

    this.applySurfaceDimensions(width);

    const img = this.stage.querySelector<HTMLImageElement>(
      "img.kdoc-drawing-img",
    );
    if (img) {
      img.alt = title || "画板";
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
    if (this.stage.querySelector("img.kdoc-drawing-img")) return;
    this.stage.textContent = "";
    const skeleton = document.createElement("div");
    skeleton.className = "kdoc-drawing-skeleton";
    skeleton.setAttribute("role", "status");
    skeleton.setAttribute("aria-label", "正在加载画板…");
    skeleton.textContent = "正在加载画板…";
    this.stage.appendChild(skeleton);
  }

  private showError() {
    this.dom.setAttribute("data-drawing-state", "error");
    this.currentSrc = null;
    this.stage.textContent = "";
    const box = document.createElement("div");
    box.className = "kdoc-drawing-missing";
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", "画板内容不可用");

    const text = document.createElement("span");
    text.textContent = "画板内容不可用";
    box.appendChild(text);

    if (this.canEdit()) {
      const retry = this.createToolbarButton({
        label: "重试",
        title: "重新加载画板内容",
        extraClass: "kdoc-drawing-retry",
        onClick: () => {
          this.showLoading();
          void this.loadPreview();
        },
      });
      box.appendChild(retry);
    }

    this.stage.appendChild(box);
  }

  private applyImage(preview: KdocDrawingPreview) {
    this.dom.setAttribute("data-drawing-state", "ready");
    this.currentSrc = preview.src;
    this.currentRelease = preview.release;
    this.stage.textContent = "";

    const img = document.createElement("img");
    img.className = "kdoc-drawing-img";
    img.src = preview.src;
    img.alt = drawingTitleOf(this.node) || preview.title?.trim() || "画板";
    img.loading = "lazy";
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("load", () => {
      if (
        img.naturalWidth > 0 &&
        img.naturalHeight > 0 &&
        Number.isFinite(img.naturalWidth / img.naturalHeight)
      ) {
        this.naturalRatio = img.naturalWidth / img.naturalHeight;
        this.applySurfaceDimensions(drawingWidthOf(this.node));
      }
    });
    img.addEventListener("error", () => {
      if (this.destroyed) return;
      this.showError();
    });
    this.stage.appendChild(img);
    this.applySurfaceDimensions(drawingWidthOf(this.node));
    this.applyStageTransform();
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
    if (!this.canEdit()) return;
    const pos = this.resolvePos();
    if (pos === null) return;
    const current = this.view.state.doc.nodeAt(pos);
    if (!current || current.type.name !== "drawingBlock") return;
    const nextAttrs = {
      ...current.attrs,
      ...patch,
    };
    const tr = closeHistory(
      this.view.state.tr.setNodeMarkup(pos, undefined, nextAttrs),
    );
    this.view.dispatch(tr);
  }

  private async openEditor() {
    if (!this.canEdit() || this.editingInModal) return;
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
        ...(saved.title?.trim() ? { title: saved.title.trim() } : {}),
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

  private copyBlockLink() {
    const id = this.blockId();
    if (!id) return;
    if (this.hostHooks?.onCopyBlockLink) {
      this.hostHooks.onCopyBlockLink(id);
    } else if (
      typeof window !== "undefined" &&
      typeof navigator !== "undefined" &&
      navigator.clipboard?.writeText
    ) {
      const base = window.location.href.split("#")[0] ?? "";
      void navigator.clipboard.writeText(`${base}#${encodeURIComponent(id)}`);
    }
    if (this.copyLinkBtn) {
      const iconEl = this.copyLinkBtn.querySelector(".kdoc-drawing-icon");
      if (iconEl) iconEl.innerHTML = SVG_ICONS.check;
      this.copyLinkBtn.classList.add("is-copied");
      if (this.copyResetTimer !== null) {
        window.clearTimeout(this.copyResetTimer);
      }
      this.copyResetTimer = window.setTimeout(() => {
        if (this.copyLinkBtn) {
          const el = this.copyLinkBtn.querySelector(".kdoc-drawing-icon");
          if (el) el.innerHTML = SVG_ICONS.link;
          this.copyLinkBtn.classList.remove("is-copied");
        }
        this.copyResetTimer = null;
      }, 1500);
    }
  }

  private async resolveDownloadHref(): Promise<{
    href: string;
    release?: () => void;
  } | null> {
    const drawingId = drawingIdOf(this.node);
    const version = drawingVersionOf(this.node);
    if (!drawingId || typeof document === "undefined") return null;

    const service = this.previewHost?.current?.drawings;
    if (this.currentSrc) {
      return { href: this.currentSrc };
    }
    if (service?.getDrawingPreview) {
      const preview = await service
        .getDrawingPreview(drawingId, version)
        .catch(() => null);
      if (preview?.src) {
        return { href: preview.src, release: preview.release };
      }
    }
    if (service?.getRevisionSvgUrl) {
      const url = service.getRevisionSvgUrl(drawingId, version);
      if (url) return { href: url };
    }
    return null;
  }

  private triggerDownload(href: string, filename: string) {
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    a.rel = "noopener noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  private async downloadSvg() {
    const resolved = await this.resolveDownloadHref();
    if (!resolved) return;
    const drawingId = drawingIdOf(this.node);
    const version = drawingVersionOf(this.node);
    const name = safeFileName(drawingTitleOf(this.node), drawingId);
    try {
      this.triggerDownload(resolved.href, `${name}-v${version}.svg`);
    } finally {
      resolved.release?.();
    }
  }

  private async downloadPng() {
    const resolved = await this.resolveDownloadHref();
    if (!resolved) return;
    const drawingId = drawingIdOf(this.node);
    const version = drawingVersionOf(this.node);
    const name = safeFileName(drawingTitleOf(this.node), drawingId);
    try {
      const imgEl = this.stage.querySelector<HTMLImageElement>(
        "img.kdoc-drawing-img",
      );
      const pngBlob = await rasterizeSvgUrlToPngBlob(resolved.href, imgEl);
      if (pngBlob && typeof URL !== "undefined" && URL.createObjectURL) {
        const pngUrl = URL.createObjectURL(pngBlob);
        try {
          this.triggerDownload(pngUrl, `${name}-v${version}.png`);
        } finally {
          setTimeout(() => URL.revokeObjectURL(pngUrl), 1000);
        }
        return;
      }
      this.triggerDownload(resolved.href, `${name}-v${version}.svg`);
    } finally {
      resolved.release?.();
    }
  }

  private async copyImageToClipboard() {
    const resolved = await this.resolveDownloadHref();
    if (!resolved) return;
    try {
      const imgEl = this.stage.querySelector<HTMLImageElement>(
        "img.kdoc-drawing-img",
      );
      const pngBlob = await rasterizeSvgUrlToPngBlob(resolved.href, imgEl);
      if (
        pngBlob &&
        typeof ClipboardItem !== "undefined" &&
        typeof navigator !== "undefined" &&
        navigator.clipboard?.write
      ) {
        await navigator.clipboard.write([
          new ClipboardItem({ "image/png": pngBlob }),
        ]);
      } else if (
        typeof navigator !== "undefined" &&
        navigator.clipboard?.writeText
      ) {
        await navigator.clipboard.writeText(resolved.href);
      }
    } catch {
      // ignore clipboard permission errors cleanly
    } finally {
      resolved.release?.();
    }
  }

  private placeCursorNearBlock(clientX: number) {
    const pos = this.resolvePos();
    if (pos === null || !this.view.state || !this.view.dispatch) return;
    const doc = this.view.state.doc;
    const frameRect = this.frame.getBoundingClientRect();
    const clickedLeft = clientX < frameRect.left;
    const afterPos = Math.min(doc.content.size, pos + this.node.nodeSize);
    const nextSelection = clickedLeft
      ? (TextSelection.findFrom(doc.resolve(pos), -1) ??
        TextSelection.findFrom(doc.resolve(afterPos), 1))
      : (TextSelection.findFrom(doc.resolve(afterPos), 1) ??
        TextSelection.findFrom(doc.resolve(pos), -1));
    if (!nextSelection) return;
    this.view.dispatch(this.view.state.tr.setSelection(nextSelection));
    this.view.focus?.();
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
    this.updateToolbarPlacement();
    if (!this.isEditingCaption) {
      this.renderCaption();
    }
  }

  deselectNode() {
    this.dom.classList.remove("ProseMirror-selectednode", "is-selected");
    this.closeMenus();
    if (!this.isEditingCaption) {
      this.renderCaption();
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "drawingBlock") return false;
    const prevId = drawingIdOf(this.node);
    const prevVersion = drawingVersionOf(this.node);
    this.node = node;
    this.syncAttributes();
    this.syncEditControls();
    if (!this.isEditingCaption) {
      this.renderCaption();
    }
    if (
      drawingIdOf(node) !== prevId ||
      drawingVersionOf(node) !== prevVersion
    ) {
      this.resetViewTransform();
      this.showLoading();
      void this.loadPreview();
    }
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target;
    if (!(target instanceof Node)) return false;
    if (
      target === this.dom &&
      (event.type === "mousedown" ||
        event.type === "mouseup" ||
        event.type === "pointerdown" ||
        event.type === "pointerup" ||
        event.type === "click" ||
        event.type === "dblclick")
    ) {
      return true;
    }
    if (this.toolbar.contains(target)) return true;
    if (this.isEditingCaption) return true;
    if (
      target instanceof Element &&
      (target.closest("button") ||
        target.closest(".kdoc-drawing-resize-handle") ||
        target.closest(".kdoc-drawing-caption-input"))
    ) {
      return true;
    }
    return false;
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy() {
    this.unsubscribePerm();
    this.destroyed = true;
    this.closeMenus();
    if (this.placementRaf) {
      if (typeof window !== "undefined" && window.cancelAnimationFrame) {
        window.cancelAnimationFrame(this.placementRaf);
      } else if (typeof window !== "undefined") {
        window.clearTimeout(this.placementRaf);
      }
      this.placementRaf = 0;
    }
    if (this.onScrollOrResize) {
      if (typeof document !== "undefined") {
        document.removeEventListener("scroll", this.onScrollOrResize, true);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", this.onScrollOrResize);
      }
      this.onScrollOrResize = null;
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
    this.removeResizeHandles();
    if (this.clickResetTimer !== null) {
      window.clearTimeout(this.clickResetTimer);
      this.clickResetTimer = null;
    }
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    this.releasePreview();
  }
}
