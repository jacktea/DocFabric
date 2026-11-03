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
import type { Transaction } from "@tiptap/pm/state";
import { assetPreviews } from "../components/assets/assetPreview.ts";
import {
  resolveImageDisplay,
  type ImageDisplayRef,
  type ImageDisplayState,
} from "./imageDisplay.ts";
import {
  aspectRatioOf,
  clampImageSize,
  displaySizeOf,
  imageAlignOf,
  resizeFromDrag,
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
    state?: { tr: Transaction };
    dispatch?: (tr: Transaction) => void;
  };
  /** P2-T030：Tiptap NodeView props.getPos——拖拽结束回写 attrs 用。 */
  private getPos: (() => number | undefined) | undefined;
  private generation = 0;
  /** 当前持有的共享 objectURL 引用（(assetId, version) 缓存键）。 */
  private acquiredKey: string | null = null;
  private body: HTMLElement;
  private meta: HTMLElement;
  private handle: HTMLSpanElement | null = null;

  constructor(
    props: {
      node: ProseMirrorNode;
      view: {
        editable: boolean;
        state?: { tr: Transaction };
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
    this.dom.className = "reference-block image-block";
    this.dom.setAttribute("contenteditable", "false");
    // 块身份与旧 renderHTML 一致：浮动层与自动化脚本按 data-block-id 定位。
    if (typeof this.node.attrs.id === "string")
      this.dom.setAttribute("data-block-id", this.node.attrs.id);
    this.meta = document.createElement("div");
    this.meta.className = "image-block-meta";
    this.body = document.createElement("div");
    this.body.className = "image-block-body";
    this.dom.append(this.meta, this.body);
    this.renderMeta();
    this.showLoading();
    void this.resolve();
  }

  private get blockId(): string {
    return typeof this.node.attrs.id === "string" ? this.node.attrs.id : "";
  }

  private renderMeta() {
    const { assetId, altText } = this.node.attrs as {
      assetId?: string;
      altText?: string;
    };
    this.meta.textContent = "";
    const label = document.createElement("span");
    label.className = "image-block-label";
    label.textContent = `图片 Asset · ${assetId ?? ""}`;
    const caliber = document.createElement("span");
    caliber.className = "image-block-caliber";
    caliber.setAttribute("data-image-caliber", "");
    const pinned =
      assetId !== undefined
        ? this.ref.current.record.pinnedVersion(this.blockId, assetId)
        : undefined;
    caliber.textContent =
      pinned !== undefined
        ? `显示 v${pinned}（本次所选）`
        : "显示素材最新版本（重开后口径）";
    const alt = document.createElement("span");
    alt.className = "image-block-alt";
    alt.textContent =
      altText === undefined
        ? "AltText 继承素材默认"
        : altText === ""
          ? "AltText 显式空（装饰图片）"
          : `AltText（覆写）"${altText}"`;
    this.meta.append(label, caliber, alt);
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
    const img = this.body.querySelector<HTMLImageElement>(
      "img.image-block-img",
    );
    if (img) {
      img.style.width = width !== null ? `${width}px` : "";
      img.style.height = height !== null ? `${height}px` : "";
      img.style.marginLeft =
        align === "center" || align === "right" ? "auto" : "";
      img.style.marginRight = align === "center" ? "auto" : "";
    }
  }

  /** 只在可编辑 + 选中时挂缩放角柄；只读态从不出现。 */
  private mountHandle() {
    if (!this.view.editable || this.handle) return;
    const handle = document.createElement("span");
    handle.className = "image-resize-handle";
    handle.setAttribute("data-image-resize-handle", "se");
    handle.setAttribute("role", "presentation");
    handle.title = "拖拽调整显示尺寸（锁定宽高比）";
    handle.addEventListener("pointerdown", this.onResizeStart);
    this.dom.append(handle);
    this.handle = handle;
  }

  private removeHandle() {
    if (this.handle) {
      this.handle.removeEventListener("pointerdown", this.onResizeStart);
      this.handle.remove();
      this.handle = null;
    }
  }

  /**
   * 手写 pointer 拖拽（无新依赖）：拖拽期间只做 DOM 预览（不进历史），
   * pointerup 一次性 setNodeMarkup 写回 attrs——一个事务即 undo 一步。
   * 宽度跟随水平位移，宽高比可定时高度按比例取整；夹紧到编辑器区间。
   */
  private onResizeStart = (event: PointerEvent) => {
    if (!this.view.editable || event.button !== 0) return;
    const pos = this.getPos?.();
    if (pos === undefined || pos === null) return;
    event.preventDefault();
    event.stopPropagation();
    const img = this.body.querySelector<HTMLImageElement>(
      "img.image-block-img",
    );
    const rect = img?.getBoundingClientRect();
    const attrs = this.node.attrs as { width?: unknown };
    const startWidth =
      rect?.width ?? displaySizeOf(attrs).width ?? clampImageSize(320);
    const ratio = aspectRatioOf(attrs, img ?? null);
    const startX = event.clientX;
    let preview: { width: number; height: number | null } | null = null;
    const onMove = (moveEvent: PointerEvent) => {
      preview = resizeFromDrag(startWidth, moveEvent.clientX - startX, ratio);
      if (img) {
        img.style.width = `${preview.width}px`;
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
  }

  private showLoading() {
    this.dom.setAttribute("data-image-display", "loading");
    this.body.textContent = "";
    const status = document.createElement("span");
    status.className = "image-block-placeholder";
    status.setAttribute("data-image-display-state", "loading");
    status.setAttribute("role", "status");
    status.textContent = "正在读取图片…";
    this.body.append(status);
  }

  private apply(state: ImageDisplayState) {
    this.dom.setAttribute("data-image-display", state.kind);
    if (state.kind === "loading") return this.showLoading();
    this.dom.setAttribute("data-image-pinned", String(state.pinned));
    if (state.version !== undefined)
      this.dom.setAttribute("data-image-version", String(state.version));
    this.body.textContent = "";
    if (state.kind === "image") {
      const img = document.createElement("img");
      img.src = state.url;
      img.alt = state.alt;
      img.draggable = false;
      // P2-T025: 编辑器内长文档滚动时延迟解码/加载（Blob URL 亦有解码成本；
      // 加载态由 data-image-display=loading 的占位先行呈现）。
      img.loading = "lazy";
      img.decoding = "async";
      img.className = "image-block-img";
      img.setAttribute("data-image-display-state", "image");
      img.setAttribute("data-image-alt-source", state.altSource ?? "default");
      // 字节解码失败（如损坏字节）回退占位，绝不渲染破图。
      img.addEventListener("error", () => {
        this.apply({
          kind: "placeholder",
          reason: "failed",
          version: state.version,
          pinned: state.pinned,
        });
      });
      // P2-T025: 只读态点击放大（lightbox）；可编辑态点击交还 ProseMirror
      // 的 NodeSelection（浮动块 UI 与 contextual toolbar 依赖它），预览经
      // contextual toolbar / 气泡菜单按钮进入——与 air-editor 的"编辑态选中、
      // 只读态预览"交互一致。未接线 onPreview（单测/离线）时零副作用。
      img.addEventListener("click", () => {
        if (!this.view.editable && this.ref.current.onPreview) {
          this.ref.current.onPreview({
            assetId: String(this.node.attrs.assetId ?? ""),
            altText: this.node.attrs.altText,
            blockId: this.blockId,
          });
        }
      });
      this.body.append(img);
      this.applyDisplayAttrs();
      return;
    }
    const placeholder = document.createElement("span");
    placeholder.className = "image-block-placeholder";
    placeholder.setAttribute("data-image-display-state", state.reason);
    placeholder.setAttribute("role", "img");
    placeholder.setAttribute(
      "aria-label",
      `图片无法显示：${reasonCopy[state.reason]}`,
    );
    placeholder.textContent = `图片无法显示：${reasonCopy[state.reason]}`;
    if (state.reason !== "non-image") {
      placeholder.title = "点击重试";
      placeholder.addEventListener("click", () => void this.resolve());
    }
    this.body.append(placeholder);
  }

  private async resolve() {
    const { assetId, altText } = this.node.attrs as {
      assetId?: string;
      altText?: string;
    };
    if (assetId === undefined) return;
    const generation = ++this.generation;
    const previousKey = this.acquiredKey;
    this.acquiredKey = null;
    const state = await resolveImageDisplay(
      this.ref.current,
      assetId,
      altText,
      this.blockId || null,
    );
    if (generation !== this.generation) {
      // 解析期间节点已更新/销毁：立即释放本次获取的引用，不触碰 DOM。
      if (state.kind === "image")
        assetPreviews.release(`${assetId}:${state.version}`);
      return;
    }
    if (previousKey) assetPreviews.release(previousKey);
    if (state.kind === "image")
      this.acquiredKey = `${assetId}:${state.version}`;
    this.apply(state);
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "image") return false;
    const prev = this.node.attrs as Record<string, unknown>;
    this.node = node;
    const next = node.attrs as Record<string, unknown>;
    this.renderMeta();
    // P2-T030：显示 attrs（width/height/align）变化只重渲染，不重新解析字节。
    if (
      prev.width !== next.width ||
      prev.height !== next.height ||
      prev.align !== next.align
    ) {
      this.applyDisplayAttrs();
    }
    if (
      prev.assetId !== next.assetId ||
      prev.altText !== next.altText ||
      prev.id !== next.id
    ) {
      this.releaseAcquired();
      this.showLoading();
      void this.resolve();
    }
    return true;
  }

  selectNode() {
    this.dom.classList.add("image-block-selected");
    this.mountHandle();
  }

  deselectNode() {
    this.dom.classList.remove("image-block-selected");
    this.removeHandle();
  }

  ignoreMutation() {
    // 本 NodeView 完全自管子树，ProseMirror 无需协调其内部变更。
    return true;
  }

  destroy() {
    this.generation += 1;
    this.removeHandle();
    this.releaseAcquired();
  }
}
