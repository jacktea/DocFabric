// image 节点的显示期 NodeView（P2-T017）。保持"引用保留"的块语义
// （data-block-id / reference-block / contenteditable=false / 可选中），
// 在其内经 imageDisplay.resolveImageDisplay 渲染真实字节 <img>（Blob URL）
// 或诚实占位；素材不可达（404/403/网络/非图片）时说明原因、不破版、
// 不渲染破图，节点保持可选中以经既有 contextual toolbar 重选素材。
// 不测量自身 DOM（浮动层测量在 React 侧且已有 isConnected 守卫）；
// 文档 JSON 只含 id/assetId/altText 与 P2-T030 显示 attrs
// （width/height/align——渲染取 attrs，拖拽结束一次性 setNodeMarkup，
// undo 一步），版本记录留在会话级 Map 中。
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, NodeSelection, type Transaction } from "@tiptap/pm/state";
import {
  isBlockEditableInView,
  subscribeBlockPermissionSync,
} from "./blockPermission.ts";
import { assetPreviews } from "./assetPreviewStore.ts";
import {
  resolveImageNodeDisplay,
  type ImageDisplayRef,
  type ImageDisplayState,
} from "./imageDisplay.ts";
import {
  aspectRatioOf,
  clampImageSize,
  defaultSvgWidthForContainer,
  displaySizeOf,
  imageAlignOf,
  isSvgMediaType,
  resizeFromCornerDrag,
  type ResizeCorner,
  IMAGE_MAX_PX,
  IMAGE_MIN_PX,
} from "./imageResize.ts";

type PlaceholderReason = Extract<
  ImageDisplayState,
  { kind: "placeholder" }
>["reason"];

const reasonCopy: Record<PlaceholderReason, string> = {
  unavailable: "素材不存在或不可见（可能已归档或删除）",
  denied: "图片需要登录或当前账号无访问权限（401/403）",
  failed: "图片加载失败",
  "non-image": "该素材不是可显示的图片类型",
};

export class ImageNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private ref: ImageDisplayRef;
  private view: {
    editable: boolean;
    state?: EditorState | { tr: Transaction; doc?: ProseMirrorNode };
    dispatch?: (tr: Transaction) => void;
  };
  /** P2-T030：Tiptap NodeView props.getPos——拖拽结束回写 attrs 用。 */
  private getPos: (() => number | undefined) | undefined;
  private generation = 0;
  /** 当前持有的共享 objectURL 引用（(assetId, version) 缓存键）。 */
  private acquiredKey: string | null = null;
  /** 统一 KdocResourceAdapter 返回的资源释放回调。 */
  private adapterRelease: (() => void) | null = null;
  /** 最近一次解析出的媒体类型（用于无尺寸 SVG 渲染期半宽兜底）。 */
  private resolvedMediaType: string | null = null;
  private body: HTMLElement;
  private figure: HTMLElement;
  private meta: HTMLElement;
  private captionContainer: HTMLElement;
  private imgWrapper: HTMLElement | null = null;
  private handles: HTMLSpanElement[] = [];
  private isEditingCaption = false;
  private resolvedDefaultAlt = "";
  private selectedAt = 0;
  private wasSelectedBeforePointerDown = false;

  constructor(
    props: {
      node: ProseMirrorNode;
      view: {
        editable: boolean;
        state?: EditorState | { tr: Transaction; doc?: ProseMirrorNode };
        dispatch?: (tr: Transaction) => void;
      };
      getPos?: () => number | undefined;
    },
    ref: ImageDisplayRef,
  ) {
    this.node = props.node;
    this.view = props.view;
    this.getPos = props.getPos;
    this.ref = ref;
    this.dom = document.createElement("div");
    this.dom.className = "reference-block image-block kdoc-image";
    this.dom.setAttribute("contenteditable", "false");
    // 块身份与旧 renderHTML 一致：浮动层与自动化脚本按 data-block-id 定位。
    if (typeof this.node.attrs.id === "string")
      this.dom.setAttribute("data-block-id", this.node.attrs.id);
    this.meta = document.createElement("div");
    this.meta.className = "image-block-meta";
    this.body = document.createElement("div");
    this.body.className = "image-block-body";
    this.figure = document.createElement("div");
    this.figure.className = "image-figure";
    this.captionContainer = document.createElement("div");
    this.captionContainer.className = "image-block-caption";
    this.figure.append(this.captionContainer);
    this.body.append(this.figure);
    this.dom.append(this.meta, this.body);
    this.dom.addEventListener("start-edit-caption", () => {
      this.isEditingCaption = true;
      this.renderCaption();
    });
    this.renderMeta();
    this.renderCaption();
    this.showLoading();
    this.unsubscribePerm = subscribeBlockPermissionSync(
      this.view as Parameters<typeof subscribeBlockPermissionSync>[0],
      () => {
        if (!this.canEdit()) {
          this.isEditingCaption = false;
          this.removeHandle();
        } else if (this.dom.classList.contains("image-block-selected")) {
          this.mountHandle();
        }
        this.renderCaption();
      },
    );
    void this.resolve();
  }

  private unsubscribePerm: () => void = () => {};

  private canEdit(): boolean {
    return isBlockEditableInView(
      this.view as Parameters<typeof isBlockEditableInView>[0],
      this.getPos,
    );
  }

  private get blockId(): string {
    return typeof this.node.attrs.id === "string" ? this.node.attrs.id : "";
  }

  private renderMeta() {
    const { assetId, src, altText } = this.node.attrs as {
      assetId?: string;
      src?: string;
      altText?: string;
    };
    this.meta.textContent = "";
    const label = document.createElement("span");
    label.className = "image-block-label";
    label.textContent =
      assetId !== undefined && assetId !== null && assetId !== ""
        ? `图片 Asset · ${assetId}`
        : src && src.trim().toLowerCase().startsWith("data:")
          ? "内联图片 (Base64)"
          : src
            ? "外部图片 URL"
            : "图片 Asset · ";
    const caliber = document.createElement("span");
    caliber.className = "image-block-caliber";
    caliber.setAttribute("data-image-caliber", "");
    const pinned =
      assetId !== undefined && assetId !== null
        ? this.ref.current.record.pinnedVersion(this.blockId, assetId)
        : undefined;
    caliber.textContent =
      assetId !== undefined && assetId !== null && assetId !== ""
        ? pinned !== undefined
          ? `显示 v${pinned}（本次所选）`
          : "显示素材最新版本（重开后口径）"
        : "外部资源（external-allowed）";
    const alt = document.createElement("span");
    alt.className = "image-block-alt";
    alt.textContent =
      altText === undefined || altText === null
        ? "AltText 继承素材默认"
        : altText === ""
          ? "AltText 显式空（装饰图片）"
          : `AltText（覆写）"${altText}"`;
    this.meta.append(label, caliber, alt);
  }

  private containerContentWidth(): number | null {
    const raw =
      this.dom.clientWidth ||
      this.body.clientWidth ||
      (this.dom.parentElement ? this.dom.parentElement.clientWidth : 0);
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }

  private applyZeroSizeSvgFallback(img: HTMLImageElement) {
    const attrs = this.node.attrs as { width?: unknown; height?: unknown };
    const { width, height } = displaySizeOf(attrs);
    if (width !== null || height !== null) return;
    if (!isSvgMediaType(this.resolvedMediaType)) return;
    const measuredWidth =
      typeof img.getBoundingClientRect === "function"
        ? img.getBoundingClientRect().width
        : Number.POSITIVE_INFINITY;
    const lacksIntrinsicWidth = img.complete
      ? img.naturalWidth === 0 || measuredWidth < 2
      : measuredWidth < 2;
    if (!lacksIntrinsicWidth) return;
    img.style.width = `${defaultSvgWidthForContainer(this.containerContentWidth())}px`;
    img.style.height = "auto";
  }

  /**
   * P2-T030：按 attrs 渲染显示口径。width/height 以整数 px 写在 img（缺省
   * 保持自适应/最大宽度行为）；align 缺省 = left 即当前行为——img 是
   * display:block，居中/右置用 margin auto 表达（不产生文本环绕），占位
   * 等 inline 内容另经块体 text-align 保持一致。
   */
  private applyDisplayAttrs() {
    const attrs = this.node.attrs as { width?: unknown; height?: unknown };
    const { width, height } = displaySizeOf(attrs);
    const align = imageAlignOf(this.node.attrs.align);
    this.body.style.textAlign = align === "left" ? "" : align;
    const img = this.dom.querySelector<HTMLImageElement>("img.image-block-img");
    if (img) {
      img.style.width = width !== null ? `${width}px` : "";
      const ratio = aspectRatioOf(attrs, img);
      if (ratio && Number.isFinite(ratio) && ratio > 0) {
        img.style.aspectRatio = `${ratio}`;
      } else {
        img.style.aspectRatio = "";
      }
      img.style.height = height !== null ? `${height}px` : "auto";
      if (
        width === null &&
        height === null &&
        isSvgMediaType(this.resolvedMediaType)
      ) {
        if (img.complete) {
          this.applyZeroSizeSvgFallback(img);
        } else {
          img.addEventListener(
            "load",
            () => this.applyZeroSizeSvgFallback(img),
            { once: true },
          );
        }
      }
    }
  }

  private effectiveAltText(): string {
    const explicit = this.node.attrs.altText as string | undefined | null;
    if (explicit !== undefined && explicit !== null) return explicit;
    return this.resolvedDefaultAlt;
  }

  private renderCaption() {
    const altText = this.effectiveAltText();
    this.captionContainer.textContent = "";
    if (this.isEditingCaption) {
      const input = document.createElement("input");
      input.className = "image-caption-input";
      input.placeholder = "输入图片描述...";
      input.value = altText;
      let committed = false;
      const save = () => {
        if (committed) return;
        committed = true;
        const nextVal = input.value.trim();
        const pos = this.getPos?.();
        if (pos !== undefined && this.view.dispatch && this.view.state) {
          const doc =
            "doc" in this.view.state && this.view.state.doc
              ? (this.view.state.doc as ProseMirrorNode)
              : undefined;
          const currentNode = doc ? doc.nodeAt(pos) : null;
          if (currentNode && currentNode.type.name === "image") {
            const currentAttrs = currentNode.attrs;
            this.view.dispatch(
              this.view.state.tr.setNodeMarkup(pos, undefined, {
                ...currentAttrs,
                altText: nextVal === "" ? "" : nextVal,
              }),
            );
          }
        }
        const img = this.dom.querySelector<HTMLImageElement>(
          "img.image-block-img",
        );
        if (img) {
          img.alt = nextVal;
        }
        this.isEditingCaption = false;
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
      this.captionContainer.append(input);
      setTimeout(() => {
        input.focus();
        input.select();
      }, 0);
    } else if (altText) {
      const span = document.createElement("span");
      span.className = "image-caption-text kdoc-image-caption";
      span.textContent = altText;
      span.title = "点击编辑描述";
      span.addEventListener("click", (e) => {
        if (this.canEdit()) {
          e.stopPropagation();
          this.isEditingCaption = true;
          this.renderCaption();
        }
      });
      this.captionContainer.append(span);
    } else if (
      this.canEdit() &&
      this.dom.classList.contains("image-block-selected")
    ) {
      // 选中态且未设置描述时，展示轻量占位，方便直接点击编辑
      const span = document.createElement("span");
      span.className =
        "image-caption-text image-caption-placeholder kdoc-image-caption";
      span.textContent = "添加图片描述";
      span.title = "点击编辑描述";
      span.addEventListener("click", (e) => {
        if (this.canEdit()) {
          e.stopPropagation();
          this.isEditingCaption = true;
          this.renderCaption();
        }
      });
      this.captionContainer.append(span);
    }
  }

  /** 只在可编辑 + 选中时挂 4 个顶点的缩放角柄；只读态从不出现。挂在紧贴图片的 imgWrapper 内部。 */
  private mountHandle() {
    if (!this.canEdit() || !this.imgWrapper) return;
    this.removeHandle();
    const target = this.imgWrapper;
    const corners = ["nw", "ne", "sw", "se"] as const;
    for (const corner of corners) {
      const handle = document.createElement("span");
      handle.className = `image-resize-handle image-resize-handle-${corner}`;
      handle.setAttribute("data-image-resize-handle", corner);
      handle.setAttribute("role", "presentation");
      handle.title = "拖拽调整显示尺寸（锁定宽高比）";
      handle.addEventListener("pointerdown", (e) =>
        this.onResizeStart(e, corner),
      );
      target.append(handle);
      this.handles.push(handle);
    }
  }

  private removeHandle() {
    for (const handle of this.handles) {
      handle.remove();
    }
    this.handles = [];
    const oldHandles = this.dom.querySelectorAll?.(".image-resize-handle");
    if (oldHandles) {
      oldHandles.forEach((h) => h.remove());
    }
  }

  /**
   * 手写 pointer 拖拽（无新依赖）：拖拽期间只做 DOM 预览（不进历史），
   * pointerup 一次性 setNodeMarkup 写回 attrs——一个事务即 undo 一步。
   * 宽度跟随水平位移，宽高比可定时高度按比例取整；夹紧到编辑器区间，不超过容器宽度。
   */
  private onResizeStart = (
    event: PointerEvent,
    corner: ResizeCorner = "se",
  ) => {
    if (!this.canEdit() || event.button !== 0) return;
    const pos = this.getPos?.();
    if (pos === undefined || pos === null) return;
    event.preventDefault();
    event.stopPropagation();
    const img = this.body.querySelector<HTMLImageElement>(
      "img.image-block-img",
    );
    const rect = img?.getBoundingClientRect();
    const attrs = this.node.attrs as { width?: unknown; height?: unknown };
    const startWidth =
      rect?.width ?? displaySizeOf(attrs).width ?? clampImageSize(320);
    let ratio = aspectRatioOf(attrs, img ?? null);
    if (
      (ratio === null || !Number.isFinite(ratio) || ratio <= 0) &&
      rect &&
      rect.height > 0
    ) {
      ratio = rect.width / rect.height;
    }

    // 获取当前图片所在块的物理可用宽度，作为最大宽度上限
    const blockWidth =
      this.dom.clientWidth ||
      this.body.clientWidth ||
      (this.dom.parentElement ? this.dom.parentElement.clientWidth : 0) ||
      800;
    const maxAllowedWidth = Math.min(
      IMAGE_MAX_PX,
      Math.max(IMAGE_MIN_PX, Math.floor(blockWidth)),
    );

    const startX = event.clientX;
    let preview: { width: number; height: number | null } | null = null;
    const onMove = (moveEvent: PointerEvent) => {
      preview = resizeFromCornerDrag(
        corner,
        startWidth,
        moveEvent.clientX - startX,
        ratio,
        maxAllowedWidth,
      );
      if (img) {
        img.style.width = `${preview.width}px`;
        if (ratio && Number.isFinite(ratio) && ratio > 0) {
          img.style.aspectRatio = `${ratio}`;
        }
        if (preview.height !== null) img.style.height = `${preview.height}px`;
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointercancel", onCancel);
      if (preview) this.commitResize(pos, preview);
    };
    const onCancel = () => {
      window.removeEventListener("pointermove", onMove);
      // 取消即丢弃预览；applyDisplayAttrs 在下一次 update 时恢复 attrs 口径。
      window.removeEventListener("pointerup", onUp);
      this.applyDisplayAttrs();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", onCancel, { once: true });
  };

  /** 拖拽结束的一次性写回；无 view.state/dispatch（离线单测）时零副作用。 */
  private commitResize(
    pos: number,
    next: { width: number; height: number | null },
  ) {
    const dispatch = this.view.dispatch;
    const state = this.view.state;
    if (!dispatch || !state) return;
    dispatch(
      state.tr.setNodeMarkup(pos, undefined, {
        ...this.node.attrs,
        width: next.width,
        ...(next.height !== null ? { height: next.height } : {}),
      }),
    );
  }

  private releaseAcquired() {
    if (this.acquiredKey) {
      assetPreviews.release(this.acquiredKey);
      this.acquiredKey = null;
    }
    if (this.adapterRelease) {
      try {
        this.adapterRelease();
      } catch {
        // ignore cleanup errors
      }
      this.adapterRelease = null;
    }
  }

  private showLoading() {
    this.dom.setAttribute("data-image-display", "loading");
    // 若已有已渲染的图片，绝不清空（避免编辑描述或微小变动时清空/闪烁）；仅在无图时展示占位
    if (this.imgWrapper && this.figure.contains(this.imgWrapper)) return;
    const oldWrapper = this.figure.querySelector(".image-wrapper");
    oldWrapper?.remove();
    this.imgWrapper = null;
    const status = document.createElement("span");
    status.className = "image-block-placeholder";
    status.setAttribute("data-image-display-state", "loading");
    status.setAttribute("role", "status");
    status.textContent = "正在读取图片…";
    this.figure.prepend(status);
  }

  private triggerPreview() {
    if (this.ref.current.onPreview) {
      this.ref.current.onPreview({
        assetId: String(this.node.attrs.assetId ?? ""),
        ...(typeof this.node.attrs.src === "string"
          ? { src: this.node.attrs.src }
          : {}),
        altText: this.node.attrs.altText,
        blockId: this.blockId,
      });
    }
  }

  private apply(state: ImageDisplayState) {
    this.dom.setAttribute("data-image-display", state.kind);
    if (state.kind === "loading") return this.showLoading();
    this.resolvedMediaType = state.kind === "image" ? state.mediaType : null;
    this.dom.setAttribute("data-image-pinned", String(state.pinned));
    if (state.version !== undefined)
      this.dom.setAttribute("data-image-version", String(state.version));

    // 清理旧占位或旧 wrapper
    const oldPlaceholder = this.figure.querySelector(
      ".image-block-placeholder",
    );
    oldPlaceholder?.remove();
    const oldWrapper = this.figure.querySelector(".image-wrapper");
    oldWrapper?.remove();
    this.imgWrapper = null;

    if (state.kind === "image") {
      this.imgWrapper = document.createElement("div");
      this.imgWrapper.className = "image-wrapper";

      const img = document.createElement("img");
      img.src = state.url;
      img.alt = state.alt;
      img.draggable = false;
      // P2-T025: 编辑器内长文档滚动时延迟解码/加载（Blob URL 亦有解码成本；
      // 加载态由 data-image-display=loading 的占位先行呈现）。
      img.loading = "lazy";
      img.decoding = "async";
      img.className = "image-block-img kdoc-image-img";
      img.setAttribute("data-image-display-state", "image");
      img.setAttribute("data-image-alt-source", state.altSource ?? "default");
      if (state.altSource === "default") {
        this.resolvedDefaultAlt = state.alt;
        if (!this.isEditingCaption) {
          this.renderCaption();
        }
      }
      // 字节解码失败（如损坏字节）回退占位，绝不渲染破图。
      img.addEventListener("error", () => {
        this.apply({
          kind: "placeholder",
          reason: "failed",
          version: state.version,
          pinned: state.pinned,
        });
      });
      // 记录交互前是否已是选中态：pointerdown 捕获阶段先于 ProseMirror 的事件处理器触发
      img.addEventListener(
        "pointerdown",
        (e) => {
          if (e.button !== 0) return;
          this.wasSelectedBeforePointerDown = this.dom.classList.contains(
            "image-block-selected",
          );
        },
        true,
      );
      // 用户要求：首次点击是选中，二次点击才是放大预览（Lightbox）
      img.addEventListener("click", (e) => {
        if (!this.canEdit()) {
          this.triggerPreview();
          return;
        }
        e.preventDefault();
        e.stopPropagation();

        // 判定首次点击还是二次点击：
        // 1. 若 pointerdown 发生前并非选中态，或 selectNode 刚在 400ms 内触发，均为首次点击
        const isRecentSelection = Date.now() - this.selectedAt < 400;
        if (!this.wasSelectedBeforePointerDown || isRecentSelection) {
          this.wasSelectedBeforePointerDown = true;
          const pos = this.getPos?.();
          const doc =
            this.view.state && "doc" in this.view.state
              ? (this.view.state.doc as ProseMirrorNode)
              : undefined;
          if (
            pos !== undefined &&
            doc &&
            this.view.state &&
            this.view.dispatch
          ) {
            try {
              const tr = this.view.state.tr;
              const selection = NodeSelection.create(doc, pos);
              this.view.dispatch(tr.setSelection(selection));
            } catch {
              // fallback
            }
          }
          return;
        }

        // 仅在点击前已是稳定选中态时，二次点击触发全屏放大
        this.triggerPreview();
      });
      this.imgWrapper.append(img);
      // prepend 到 figure 中，使得图片位于上方，captionContainer 紧随其后位于正下方
      this.figure.prepend(this.imgWrapper);
      this.removeHandle();
      if (this.dom.classList.contains("image-block-selected")) {
        this.mountHandle();
      }
      this.applyDisplayAttrs();
      return;
    }
    const placeholder = document.createElement("span");
    placeholder.className = "image-block-placeholder";
    placeholder.setAttribute("data-image-display-state", state.reason);
    placeholder.setAttribute("role", "img");
    // 只读预览与读者端使用同一句降级文案；编辑态保留可点击重试的诊断原因。
    const message = this.canEdit()
      ? `图片无法显示：${reasonCopy[state.reason]}`
      : "此图片引用不可用。";
    placeholder.setAttribute("aria-label", message);
    placeholder.textContent = message;
    if (this.canEdit() && state.reason !== "non-image") {
      placeholder.title = "点击重试";
      placeholder.addEventListener("click", () => void this.resolve());
    }
    this.figure.prepend(placeholder);
  }

  private async resolve() {
    const { assetId, src, altText } = this.node.attrs as {
      assetId?: string;
      src?: string;
      altText?: string;
    };
    if (
      (assetId === undefined || assetId === null) &&
      (src === undefined || src === null)
    ) {
      return;
    }
    const generation = ++this.generation;
    const previousKey = this.acquiredKey;
    const previousAdapterRelease = this.adapterRelease;
    this.acquiredKey = null;
    this.adapterRelease = null;
    const state = await resolveImageNodeDisplay(
      this.ref.current,
      {
        ...(typeof assetId === "string" ? { assetId } : {}),
        ...(typeof src === "string" ? { src } : {}),
        ...(typeof altText === "string" ? { altText } : {}),
      },
      this.blockId || null,
    );
    if (generation !== this.generation) {
      // 解析期间节点已更新/销毁：立即释放本次获取的引用，不触碰 DOM。
      if (state.release) {
        state.release();
      } else if (state.kind === "image" && assetId) {
        assetPreviews.release(`${assetId}:${state.version}`);
      }
      return;
    }
    if (previousKey) assetPreviews.release(previousKey);
    if (previousAdapterRelease) {
      try {
        previousAdapterRelease();
      } catch {
        // ignore cleanup errors
      }
    }
    if (state.kind === "image") {
      if (state.release) {
        this.adapterRelease = state.release;
      } else if (assetId && this.ref.current.assetService) {
        this.acquiredKey = `${assetId}:${state.version}`;
      }
    }
    this.apply(state);
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "image") return false;
    const prev = this.node.attrs as Record<string, unknown>;
    this.node = node;
    const next = node.attrs as Record<string, unknown>;
    this.renderMeta();
    if (!this.isEditingCaption) {
      this.renderCaption();
    }
    // P2-T030：显示 attrs（width/height/align）变化只重渲染，不重新解析字节。
    if (
      prev.width !== next.width ||
      prev.height !== next.height ||
      prev.align !== next.align
    ) {
      this.applyDisplayAttrs();
    }
    // altText 变化只同步 img.alt，绝不清空或重新 resolve，避免清空图片！
    if (prev.altText !== next.altText) {
      const img = this.dom.querySelector<HTMLImageElement>(
        "img.image-block-img",
      );
      if (img) {
        img.alt = this.effectiveAltText();
      }
      if (
        (next.altText === undefined || next.altText === null) &&
        !this.resolvedDefaultAlt &&
        (next.assetId || next.src)
      ) {
        void this.resolve();
      }
    }
    // 只有在真正切换了 assetId 或外部 src 时才重新 resolve
    if (
      (prev.assetId !== next.assetId && next.assetId) ||
      (prev.src !== next.src && next.src)
    ) {
      this.resolvedDefaultAlt = "";
      this.releaseAcquired();
      this.showLoading();
      void this.resolve();
    }
    return true;
  }

  selectNode() {
    this.selectedAt = Date.now();
    this.dom.classList.add("image-block-selected");
    this.mountHandle();
    this.renderCaption();
  }

  deselectNode() {
    this.selectedAt = 0;
    this.wasSelectedBeforePointerDown = false;
    this.dom.classList.remove("image-block-selected");
    this.removeHandle();
    this.renderCaption();
  }

  stopEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "BUTTON" ||
        target.classList.contains("image-caption-input") ||
        target.classList.contains("image-resize-handle"))
    ) {
      return true;
    }
    if (this.isEditingCaption) {
      return true;
    }
    return false;
  }

  ignoreMutation() {
    // 本 NodeView 完全自管子树，ProseMirror 无需协调其内部变更。
    return true;
  }

  destroy() {
    this.unsubscribePerm();
    this.generation += 1;
    this.removeHandle();
    this.releaseAcquired();
  }
}
