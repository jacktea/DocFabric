// Editor-side NodeViews for KDoc reference leaves whose visible rendering
// needs runtime data: snippetRef expands the exact pinned revision body and
// documentRef shows the target document title. Both render the canonical
// shared markup, so edit mode, read-only preview and the published reader
// agree on the block frame and typography.

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { KDocNode } from "@docfabric/kdoc-renderer";
import type { KdocPreviewHostRef } from "./kdocPreview.ts";
import { prepareKdocPreview } from "./kdocPreview.ts";

const attrString = (attrs: Record<string, unknown>, key: string) =>
  typeof attrs[key] === "string" ? (attrs[key] as string) : "";
const attrNumber = (attrs: Record<string, unknown>, key: string) =>
  typeof attrs[key] === "number" && Number.isInteger(attrs[key])
    ? (attrs[key] as number)
    : null;

const missingCard = (text: string): HTMLElement => {
  const card = document.createElement("div");
  card.className = "kdoc-missing";
  card.textContent = text;
  return card;
};

/** KDoc snippetRef: canonical frame + expanded pinned revision body. */
export class SnippetRefNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private hostRef: KdocPreviewHostRef;
  private body: HTMLElement;
  private generation = 0;
  private release: (() => void) | null = null;

  constructor(props: { node: ProseMirrorNode }, hostRef: KdocPreviewHostRef) {
    this.node = props.node;
    this.hostRef = hostRef;
    this.dom = document.createElement("div");
    this.dom.className = "kdoc-snippet";
    this.dom.setAttribute("contenteditable", "false");
    this.applyBlockId();
    const label = document.createElement("div");
    label.className = "kdoc-snippet-label";
    label.textContent = "引用内容";
    this.body = document.createElement("div");
    this.body.className = "kdoc-snippet-body";
    this.dom.append(label, this.body);
    // Expanded content is a preview inside the document; never navigate away.
    this.dom.addEventListener("click", (event) => {
      if ((event.target as HTMLElement | null)?.closest("a"))
        event.preventDefault();
    });
    void this.resolve();
  }

  private applyBlockId() {
    const id = this.node.attrs.id;
    if (typeof id === "string") this.dom.setAttribute("data-block-id", id);
    else this.dom.removeAttribute("data-block-id");
  }

  private async resolve() {
    const generation = ++this.generation;
    this.release?.();
    this.release = null;
    this.body.textContent = "";
    const loading = document.createElement("div");
    loading.className = "kdoc-missing";
    loading.textContent = "正在读取片段…";
    this.body.append(loading);

    const host = this.hostRef.current;
    const snippetId = attrString(this.node.attrs, "snippetId");
    const revision = attrNumber(this.node.attrs, "revision");
    if (!host || !snippetId || revision === null) {
      this.body.textContent = "";
      this.body.append(missingCard("固定引用不可用。"));
      return;
    }
    try {
      const snippet = await host.snippets.getSnippetRevision(
        snippetId,
        host.locale,
        revision,
      );
      if (generation !== this.generation) return;
      if (!snippet) {
        this.body.textContent = "";
        this.body.append(missingCard("固定引用不可用。"));
        return;
      }
      const prepared = await prepareKdocPreview(
        snippet.body.content as KDocNode[],
        host,
      );
      if (generation !== this.generation) {
        prepared.release();
        return;
      }
      this.release = prepared.release;
      this.body.innerHTML = prepared.html;
    } catch {
      if (generation !== this.generation) return;
      this.body.textContent = "";
      this.body.append(missingCard("固定引用不可用。"));
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "snippetRef") return false;
    const changed =
      node.attrs.snippetId !== this.node.attrs.snippetId ||
      node.attrs.revision !== this.node.attrs.revision;
    this.node = node;
    this.applyBlockId();
    if (changed) void this.resolve();
    return true;
  }

  destroy() {
    this.generation += 1;
    this.release?.();
    this.release = null;
  }

  stopEvent(event: Event): boolean {
    // Links inside the expanded body are visual references, not navigation.
    return (event.target as HTMLElement | null)?.closest("a") !== null;
  }
}

/** KDoc documentRef: canonical card with the target document's title. */
export class DocumentRefNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private hostRef: KdocPreviewHostRef;
  private title: HTMLElement;
  private openButton?: HTMLButtonElement;
  private request?: AbortController;
  private interval?: number;

  constructor(props: { node: ProseMirrorNode }, hostRef: KdocPreviewHostRef) {
    this.node = props.node;
    this.hostRef = hostRef;
    const managed = hostRef.current?.documentReferences;
    this.dom = document.createElement(managed ? "div" : "a");
    this.dom.className = "kdoc-ref-card";
    this.dom.setAttribute("contenteditable", "false");
    this.applyBlockId();
    const badge = document.createElement("span");
    badge.className = "kdoc-ref-badge";
    badge.textContent = "相关文档";
    this.title = document.createElement("span");
    this.title.className = "kdoc-ref-title";
    this.dom.append(badge, this.title);

    if (managed) {
      const actions = document.createElement("div");
      actions.className = "kdoc-ref-actions";
      this.openButton = this.button("打开目标", () => {
        const documentId = attrString(this.node.attrs, "documentId");
        const blockId = attrString(this.node.attrs, "blockId") || undefined;
        if (documentId) {
          void this.hostRef.current?.documentReferences
            ?.open(documentId, blockId)
            .finally(() => {
              if (this.dom.isConnected) void this.resolve(false);
            });
        }
      });
      actions.append(
        this.openButton,
        this.button("更换目标", () => this.edit("replace"), true),
        this.button("移除引用", () => this.edit("remove"), true),
      );
      this.dom.append(actions);
      this.interval = window.setInterval(() => {
        if (!document.hidden) void this.resolve(false);
      }, managed.refreshMs);
      window.addEventListener("focus", this.revalidate);
      window.addEventListener("offline", this.revalidate);
      window.addEventListener("online", this.revalidate);
      document.addEventListener("visibilitychange", this.revalidate);
    } else {
      this.dom.setAttribute("href", "#");
      const arrow = document.createElement("span");
      arrow.className = "kdoc-ref-arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "→";
      this.dom.append(arrow);
      this.dom.addEventListener("click", (event) => event.preventDefault());
    }
    void this.resolve(true);
  }

  private button(label: string, action: () => void, edit = false) {
    const button = document.createElement("button");
    button.type = "button";
    if (edit) button.className = "kdoc-ref-edit-action";
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }

  private edit(action: "replace" | "remove") {
    const id = attrString(this.node.attrs, "id");
    if (id) this.hostRef.current?.documentReferences?.[action](id);
  }

  private applyBlockId() {
    const id = attrString(this.node.attrs, "id");
    if (id) this.dom.setAttribute("data-block-id", id);
    else this.dom.removeAttribute("data-block-id");
  }

  private revalidate = () => {
    void this.resolve(true);
  };

  private async resolve(clear: boolean) {
    this.request?.abort();
    const { signal } = (this.request = new AbortController());
    const documentId = attrString(this.node.attrs, "documentId");
    const host = this.hostRef.current;
    const unavailable = "目标不可用或不可见";
    if (!host || !documentId) return;
    if (host.documentReferences && (clear || document.hidden)) {
      this.title.textContent = document.hidden ? "" : "正在读取目标…";
      if (this.openButton) this.openButton.disabled = true;
      if (document.hidden) return;
    } else if (!host.documentReferences) {
      this.title.textContent = documentId;
    }
    try {
      if (host.documentReferences) {
        const result = await host.documentReferences.resolve(
          documentId,
          attrString(this.node.attrs, "blockId") || undefined,
          signal,
        );
        if (signal.aborted) return;
        this.title.textContent = result.issue
          ? `${result.title} · ${result.issue}`
          : result.title;
        if (this.openButton) this.openButton.disabled = Boolean(result.issue);
      } else {
        const result = await host.documentTitles.getDocumentTitle(
          documentId,
          host.locale,
        );
        if (!signal.aborted && result) this.title.textContent = result.title;
      }
    } catch {
      if (signal.aborted || !host.documentReferences) return;
      this.title.textContent = unavailable;
      if (this.openButton) this.openButton.disabled = true;
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "documentRef") return false;
    const changed =
      node.attrs.documentId !== this.node.attrs.documentId ||
      node.attrs.blockId !== this.node.attrs.blockId;
    this.node = node;
    this.applyBlockId();
    if (changed) void this.resolve(true);
    return true;
  }

  destroy() {
    this.request?.abort();
    window.clearInterval(this.interval);
    window.removeEventListener("focus", this.revalidate);
    window.removeEventListener("offline", this.revalidate);
    window.removeEventListener("online", this.revalidate);
    document.removeEventListener("visibilitychange", this.revalidate);
  }

  stopEvent(event: Event): boolean {
    return (
      event.target instanceof HTMLElement &&
      Boolean(event.target.closest("button"))
    );
  }

  ignoreMutation(): boolean {
    return true;
  }
}

/**
 * KDoc crossSiteDocumentRef (P3-T019): the card shows only the author label and
 * the cross-site badge. The explicit Site/Document identity never renders as a
 * title, route or domain; 更换目标/移除引用 are host actions. No target
 * resolution happens here, so no private information can leak into the editor.
 */
export class CrossSiteDocumentRefNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private hostRef: KdocPreviewHostRef;
  private label: HTMLElement;

  constructor(props: { node: ProseMirrorNode }, hostRef: KdocPreviewHostRef) {
    this.node = props.node;
    this.hostRef = hostRef;
    const managed = hostRef.current?.crossSiteReferences;
    this.dom = document.createElement("div");
    this.dom.className = "kdoc-ref-card kdoc-cross-site-ref";
    this.dom.setAttribute("contenteditable", "false");
    this.applyBlockId();
    const badge = document.createElement("span");
    badge.className = "kdoc-ref-badge";
    badge.textContent = "跨站点文档";
    this.label = document.createElement("span");
    this.label.className = "kdoc-ref-title";
    this.label.textContent =
      attrString(this.node.attrs, "label") || "跨站点文档";
    this.dom.append(badge, this.label);
    if (managed) {
      const actions = document.createElement("div");
      actions.className = "kdoc-ref-actions";
      const button = (text: string, action: () => void) => {
        const element = document.createElement("button");
        element.type = "button";
        element.className = "kdoc-ref-edit-action";
        element.textContent = text;
        element.addEventListener("click", action);
        return element;
      };
      actions.append(
        button("更换目标", () => this.edit("replace")),
        button("移除引用", () => this.edit("remove")),
      );
      this.dom.append(actions);
    }
  }

  private edit(action: "replace" | "remove") {
    const id = attrString(this.node.attrs, "id");
    if (id) this.hostRef.current?.crossSiteReferences?.[action](id);
  }

  private applyBlockId() {
    const id = attrString(this.node.attrs, "id");
    if (id) this.dom.setAttribute("data-block-id", id);
    else this.dom.removeAttribute("data-block-id");
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "crossSiteDocumentRef") return false;
    this.node = node;
    this.applyBlockId();
    this.label.textContent = attrString(node.attrs, "label") || "跨站点文档";
    return true;
  }

  destroy() {}

  stopEvent(event: Event): boolean {
    return (
      event.target instanceof HTMLElement &&
      Boolean(event.target.closest("button"))
    );
  }

  ignoreMutation(): boolean {
    return true;
  }
}
