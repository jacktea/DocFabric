// image 节点的显示期 NodeView（P2-T017）。保持"引用保留"的块语义
// （data-block-id / reference-block / contenteditable=false / 可选中），
// 在其内经 imageDisplay.resolveImageDisplay 渲染真实字节 <img>（Blob URL）
// 或诚实占位；素材不可达（404/403/网络/非图片）时说明原因、不破版、
// 不渲染破图，节点保持可选中以经既有 contextual toolbar 重选素材。
// 不测量自身 DOM（浮动层测量在 React 侧且已有 isConnected 守卫）；
// 文档 JSON 只含 id/assetId/altText，版本记录留在会话级 Map 中。
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { assetPreviews } from "../components/assets/assetPreview.ts";
import {
  resolveImageDisplay,
  type ImageDisplayRef,
  type ImageDisplayState,
} from "./imageDisplay.ts";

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
  };
  private generation = 0;
  /** 当前持有的共享 objectURL 引用（(assetId, version) 缓存键）。 */
  private acquiredKey: string | null = null;
  private body: HTMLElement;
  private meta: HTMLElement;

  constructor(
    props: { node: ProseMirrorNode; view: { editable: boolean } },
    ref: ImageDisplayRef,
  ) {
    this.node = props.node;
    this.view = props.view;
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
  }

  deselectNode() {
    this.dom.classList.remove("image-block-selected");
  }

  ignoreMutation() {
    // 本 NodeView 完全自管子树，ProseMirror 无需协调其内部变更。
    return true;
  }

  destroy() {
    this.generation += 1;
    this.releaseAcquired();
  }
}
