// 附件块 NodeView（P2-T026）。能力吸收自 air-editor 的 AttachmentWrapper
// 文件卡片（图标/文件名/大小/下载），但元数据全部运行期经素材库读取——
// KDoc 的 attachment attrs 只允许 assetId，air-editor 把 fileName/fileSize
// 写进节点 attrs 的做法在这里会被适配器 fail-closed 拒绝。
// 保持"引用保留"块语义（data-block-id / reference-block / contenteditable
// =false / 可选中）；下载与更换经宿主回调（attachmentActions ref），NodeView
// 不直接持有 service（与 imageDisplay/attachmentDisplay 的稳定引用模式一致）。
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  attachmentKindOf,
  formatAttachmentMeta,
  resolveAttachmentMeta,
  type AttachmentDisplayRef,
} from "./attachmentDisplay.ts";

export interface AttachmentActions {
  /** 下载素材当前版本字节（Blob 落地，文件名取素材库元数据）。 */
  download(assetId: string): void;
  /** 打开更换对话框（AssetPicker 重选资产；AltText 语义对附件无定义）。 */
  replace(blockId: string, assetId: string): void;
}

const reasonCopy: Record<string, string> = {
  unavailable: "素材不存在或不可见（可能已归档或删除）",
  denied: "附件需要登录或当前账号无访问权限（401/403）",
  failed: "素材元数据读取失败",
};

export class AttachmentNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private ref: AttachmentDisplayRef;
  private actions: { current: AttachmentActions | null };
  /** 只读判定随点击实时读取（P2-T026 自审修正：只读态隐藏「更换」）。 */
  private view: { editable: boolean };
  private generation = 0;

  constructor(
    props: { node: ProseMirrorNode; view: { editable: boolean } },
    ref: AttachmentDisplayRef,
    actions: { current: AttachmentActions | null },
  ) {
    this.node = props.node;
    this.ref = ref;
    this.actions = actions;
    this.view = props.view;
    this.dom = document.createElement("div");
    this.dom.className = "reference-block attachment-block";
    this.dom.setAttribute("contenteditable", "false");
    if (typeof this.node.attrs.id === "string")
      this.dom.setAttribute("data-block-id", this.node.attrs.id);
    this.render();
    void this.resolve();
  }

  private get blockId(): string {
    return typeof this.node.attrs.id === "string" ? this.node.attrs.id : "";
  }

  private render() {
    this.dom.textContent = "";
    const card = document.createElement("div");
    card.className = "attachment-card kdoc-attachment";
    card.setAttribute("data-attachment-state", "loading");
    card.setAttribute("data-attachment-kind", "file");
    const header = document.createElement("div");
    header.className = "kdoc-attachment-header";
    const icon = document.createElement("span");
    icon.className = "attachment-icon kdoc-attachment-icon";
    icon.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "kdoc-attachment-label";
    label.textContent = "附件";
    const actions = document.createElement("div");
    actions.className = "attachment-actions";
    header.append(icon, label, actions);
    const body = document.createElement("div");
    body.className = "attachment-body kdoc-attachment-body";
    const name = document.createElement("span");
    name.className = "attachment-name kdoc-attachment-name";
    name.textContent = "正在读取素材元数据…";
    const meta = document.createElement("span");
    meta.className = "attachment-meta kdoc-attachment-meta";
    meta.textContent = `Asset · ${this.node.attrs.assetId ?? ""}`;
    body.append(name, meta);
    card.append(header, body);
    this.dom.append(card);
  }

  private renderReady(meta: {
    name: string;
    mediaType: string;
    byteSize?: number;
    version: number;
  }) {
    const card = this.dom.querySelector<HTMLElement>(".attachment-card");
    const icon = this.dom.querySelector<HTMLElement>(".attachment-icon");
    const label = this.dom.querySelector<HTMLElement>(".kdoc-attachment-label");
    const name = this.dom.querySelector<HTMLElement>(".attachment-name");
    const metaEl = this.dom.querySelector<HTMLElement>(".attachment-meta");
    const actions = this.dom.querySelector<HTMLElement>(".attachment-actions");
    if (!card || !icon || !label || !name || !metaEl || !actions) return;
    card.setAttribute("data-attachment-state", "ready");
    card.setAttribute("data-attachment-kind", attachmentKindOf(meta.mediaType));
    icon.textContent = "";
    label.textContent = "附件";
    name.textContent = meta.name;
    name.title = meta.name;
    metaEl.textContent = formatAttachmentMeta(meta.mediaType, meta.byteSize);
    if (this.view.editable) {
      metaEl.title = `显示素材最新版本 v${meta.version}`;
    } else {
      metaEl.removeAttribute("title");
    }
    actions.textContent = "";
    const assetId = String(this.node.attrs.assetId ?? "");
    const download = document.createElement("button");
    download.type = "button";
    download.className = "attachment-action";
    download.setAttribute("data-attachment-action", "download");
    download.textContent = "下载";
    download.addEventListener("click", () => {
      this.actions.current?.download(assetId);
    });
    const replace = document.createElement("button");
    replace.type = "button";
    replace.className = "attachment-action";
    replace.setAttribute("data-attachment-action", "replace");
    replace.textContent = "更换";
    replace.addEventListener("click", () => {
      // 只读/预览态不开放更换（自审 F1：非可编辑视图的 dispatch 也会本地
      // 改变视图内容，违反"只读下编辑操作不可用"）。
      if (!this.view.editable) return;
      this.actions.current?.replace(this.blockId, assetId);
    });
    actions.append(download, replace);
  }

  private renderPlaceholder(reason: string) {
    const card = this.dom.querySelector<HTMLElement>(".attachment-card");
    const label = this.dom.querySelector<HTMLElement>(".kdoc-attachment-label");
    const name = this.dom.querySelector<HTMLElement>(".attachment-name");
    const meta = this.dom.querySelector<HTMLElement>(".attachment-meta");
    const actions = this.dom.querySelector<HTMLElement>(".attachment-actions");
    if (!card || !label || !name || !meta || !actions) return;
    card.setAttribute("data-attachment-state", "placeholder");
    card.setAttribute("data-attachment-kind", "file");
    label.textContent = "附件";
    // 只读预览与读者端使用同一句降级文案；编辑态保留可操作的诊断原因。
    if (this.view.editable) {
      name.textContent = `附件无法显示：${reasonCopy[reason] ?? reason}`;
      meta.textContent = `Asset · ${this.node.attrs.assetId ?? ""}`;
    } else {
      name.textContent = "此附件引用不可用。";
      meta.textContent = "";
    }
    actions.textContent = "";
  }

  private async resolve() {
    const assetId = this.node.attrs.assetId;
    if (typeof assetId !== "string" || !assetId) return;
    const generation = ++this.generation;
    const state = await resolveAttachmentMeta(this.ref.current, assetId);
    if (generation !== this.generation) return;
    if (state.kind === "ready") this.renderReady(state.meta);
    else if (state.kind === "placeholder") this.renderPlaceholder(state.reason);
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "attachment") return false;
    const prev = this.node.attrs as Record<string, unknown>;
    this.node = node;
    const next = node.attrs as Record<string, unknown>;
    if (prev.assetId !== next.assetId || prev.id !== next.id) {
      this.render();
      void this.resolve();
    }
    return true;
  }

  selectNode() {
    this.dom.classList.add("attachment-block-selected");
  }

  deselectNode() {
    this.dom.classList.remove("attachment-block-selected");
  }

  ignoreMutation() {
    // 本 NodeView 完全自管子树，ProseMirror 无需协调其内部变更。
    return true;
  }

  destroy() {
    this.generation += 1;
  }
}
