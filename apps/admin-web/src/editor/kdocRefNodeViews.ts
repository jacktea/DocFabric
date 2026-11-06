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
      const snippet = await host.snippetService.getSnippetRevision(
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
  dom: HTMLAnchorElement;
  private node: ProseMirrorNode;
  private hostRef: KdocPreviewHostRef;
  private title: HTMLElement;
  private generation = 0;

  constructor(props: { node: ProseMirrorNode }, hostRef: KdocPreviewHostRef) {
    this.node = props.node;
    this.hostRef = hostRef;
    this.dom = document.createElement("a");
    this.dom.className = "kdoc-ref-card";
    this.dom.href = "#";
    this.dom.setAttribute("contenteditable", "false");
    this.applyBlockId();
    const badge = document.createElement("span");
    badge.className = "kdoc-ref-badge";
    badge.textContent = "相关文档";
    this.title = document.createElement("span");
    this.title.className = "kdoc-ref-title";
    const arrow = document.createElement("span");
    arrow.className = "kdoc-ref-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "→";
    this.dom.append(badge, this.title, arrow);
    this.dom.addEventListener("click", (event) => event.preventDefault());
    void this.resolve();
  }

  private applyBlockId() {
    const id = this.node.attrs.id;
    if (typeof id === "string") this.dom.setAttribute("data-block-id", id);
    else this.dom.removeAttribute("data-block-id");
  }

  private async resolve() {
    const generation = ++this.generation;
    const documentId = attrString(this.node.attrs, "documentId");
    const host = this.hostRef.current;
    this.title.textContent = documentId || "相关文档";
    if (!host || !documentId) return;
    try {
      const document = (await host.editorService.getDocument(documentId)).value;
      if (generation !== this.generation) return;
      const variant =
        document.variants.find((entry) => entry.locale === host.locale) ??
        document.variants[0];
      if (variant) this.title.textContent = variant.title;
    } catch {
      // Keep the documentId fallback; the card frame stays canonical.
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "documentRef") return false;
    const changed = node.attrs.documentId !== this.node.attrs.documentId;
    this.node = node;
    this.applyBlockId();
    if (changed) void this.resolve();
    return true;
  }

  ignoreMutation(): boolean {
    return true;
  }
}
