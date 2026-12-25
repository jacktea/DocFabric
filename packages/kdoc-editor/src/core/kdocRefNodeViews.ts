// Editor-side NodeViews for KDoc reference leaves whose visible rendering
// needs runtime data: snippetRef expands the exact pinned revision body and
// documentRef shows the referenced block's text with an excerpt popover. Both
// render the canonical shared markup, so edit mode, read-only preview and the
// published reader agree on the block frame and typography.

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import type { KDocDocument } from "@docfabric/kdoc-tiptap";
import {
  KDOC_ZH_LABELS,
  MAX_INCLUDE_DEPTH,
  isInsideKdocPopover,
  kdocUiLabels,
  positionKdocPopover,
  renderKdocHtml,
  repositionOpenKdocPopovers,
  resetKdocPopoverPosition,
  type KDocNode,
} from "@docfabric/kdoc-renderer";
import type { KdocPreviewHostRef } from "./kdocPreview.ts";
import { prepareKdocPreview } from "./kdocPreview.ts";
import type {
  KdocDocumentIncludeResolution,
  KdocDocumentReferenceResolution,
  KdocPreviewHost,
} from "./services.ts";
import {
  DOCUMENT_INCLUDE_UPDATE_META,
  advanceIncludeRecursionGuard,
  checkIncludeGuardViolation,
  createIncludeRecursionGuard,
  readDocumentIncludeTarget,
  type DocumentIncludeCacheEntry,
  type IncludeRecursionGuard,
} from "./documentIncludeState.ts";
import {
  blockPermissionPluginKey,
  isBlockEditableInView,
  resolveBlockPermissionAt,
  subscribeBlockPermissionSync,
} from "./blockPermission.ts";
import { getActiveElementInRoot, isEventInsideNode } from "./domRoot.ts";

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

const toKdocDocument = (body: { content: unknown[] }): KDocDocument => {
  const raw = body as Partial<KDocDocument>;
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: (Array.isArray(raw.content)
      ? raw.content
      : []) as KDocDocument["content"],
  };
};

/** KDoc snippetRef: canonical frame + expanded pinned revision body. */
export class SnippetRefNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private view?: EditorView;
  private hostRef: KdocPreviewHostRef;
  private header: HTMLElement;
  private body: HTMLElement;
  private titleEl: HTMLElement | null = null;
  private revisionEl: HTMLElement | null = null;
  private detachBtn: HTMLButtonElement | null = null;
  private openBtn: HTMLButtonElement | null = null;
  private resolvedBody: KDocDocument | null = null;
  private resolvedName = "";
  private resolveFailed = false;
  private generation = 0;
  private release: (() => void) | null = null;
  private getPos: (() => number | undefined) | undefined;
  private unsubscribePerm: () => void = () => {};

  constructor(
    props: {
      node: ProseMirrorNode;
      view?: EditorView;
      getPos?: () => number | undefined;
    },
    hostRef: KdocPreviewHostRef,
  ) {
    this.node = props.node;
    this.view = props.view;
    this.getPos = props.getPos;
    this.hostRef = hostRef;
    this.dom = document.createElement("div");
    this.dom.className = "kdoc-snippet";
    this.dom.setAttribute("contenteditable", "false");
    this.applyBlockId();

    this.header = document.createElement("div");
    this.body = document.createElement("div");
    this.body.className = "kdoc-snippet-body";
    this.dom.append(this.header, this.body);
    this.syncHeader();

    // Expanded content is a preview inside the document; never navigate away.
    this.dom.addEventListener("click", (event) => {
      if ((event.target as HTMLElement | null)?.closest("a"))
        event.preventDefault();
    });
    void this.resolve();
    this.unsubscribePerm = subscribeBlockPermissionSync(this.view, () => {
      this.syncHeader();
    });
  }

  private isEditable(): boolean {
    return isBlockEditableInView(this.view, this.getPos);
  }

  private applyBlockId() {
    const id = this.node.attrs.id;
    if (typeof id === "string") this.dom.setAttribute("data-block-id", id);
    else this.dom.removeAttribute("data-block-id");
  }

  private syncHeader() {
    const editable = this.isEditable();
    if (!editable) {
      const hostLocale = this.hostRef.current?.locale;
      const labels = hostLocale ? kdocUiLabels(hostLocale) : KDOC_ZH_LABELS;
      this.header.className = "kdoc-snippet-label";
      this.header.textContent = labels.snippetLabel;
      this.titleEl = null;
      this.revisionEl = null;
      this.detachBtn = null;
      this.openBtn = null;
      return;
    }

    if (!this.titleEl || !this.revisionEl || !this.detachBtn || !this.openBtn) {
      this.header.textContent = "";
      this.header.className = "kdoc-snippet-label kdoc-snippet-header";

      const meta = document.createElement("div");
      meta.className = "kdoc-snippet-meta";

      const badge = document.createElement("span");
      badge.className = "kdoc-snippet-badge";
      badge.textContent = "关联引用";

      this.titleEl = document.createElement("span");
      this.titleEl.className = "kdoc-snippet-title";

      this.revisionEl = document.createElement("span");
      this.revisionEl.className = "kdoc-snippet-revision";

      meta.append(badge, this.titleEl, this.revisionEl);

      const actions = document.createElement("div");
      actions.className = "kdoc-snippet-actions";

      this.detachBtn = document.createElement("button");
      this.detachBtn.type = "button";
      this.detachBtn.className = "kdoc-snippet-action";
      this.detachBtn.setAttribute("data-action", "detach");
      this.detachBtn.textContent = "转为可编辑内容";
      this.detachBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!this.isEditable() || !this.resolvedBody) return;
        const blockId = attrString(this.node.attrs, "id");
        const snippetId = attrString(this.node.attrs, "snippetId");
        const revision = attrNumber(this.node.attrs, "revision");
        if (!blockId || !snippetId || revision === null) return;
        this.hostRef.current?.onDetachSnippetRef?.(
          blockId,
          snippetId,
          revision,
          this.resolvedBody,
        );
      });

      this.openBtn = document.createElement("button");
      this.openBtn.type = "button";
      this.openBtn.className = "kdoc-snippet-action";
      this.openBtn.setAttribute("data-action", "open-source");
      this.openBtn.textContent = "查看源片段";
      this.openBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!this.isEditable()) return;
        const snippetId = attrString(this.node.attrs, "snippetId");
        const host = this.hostRef.current;
        if (!snippetId || !host?.onOpenSnippet) return;
        host.onOpenSnippet(snippetId, host.locale);
      });

      actions.append(this.detachBtn, this.openBtn);
      this.header.append(meta, actions);
    }

    const revision = attrNumber(this.node.attrs, "revision");
    this.titleEl.textContent = this.resolvedName || "片段";
    this.revisionEl.textContent =
      revision !== null ? `修订 #${revision}` : "修订未知";

    const canDetach = Boolean(this.resolvedBody) && !this.resolveFailed;
    this.detachBtn.disabled = !canDetach;
    if (!canDetach) {
      this.detachBtn.title = this.resolveFailed
        ? "固定修订正文不可用，无法转为可编辑内容"
        : "正在读取片段正文…";
    } else {
      this.detachBtn.removeAttribute("title");
    }

    const hasOpenHandler =
      typeof this.hostRef.current?.onOpenSnippet === "function";
    this.openBtn.hidden = !hasOpenHandler;
  }

  private async resolve() {
    const generation = ++this.generation;
    this.release?.();
    this.release = null;
    this.resolvedBody = null;
    this.resolvedName = "";
    this.resolveFailed = false;
    this.syncHeader();

    this.body.textContent = "";
    const loading = document.createElement("div");
    loading.className = "kdoc-missing";
    loading.textContent = "正在读取片段…";
    this.body.append(loading);

    const host = this.hostRef.current;
    const snippetId = attrString(this.node.attrs, "snippetId");
    const revision = attrNumber(this.node.attrs, "revision");
    if (!host || !snippetId || revision === null) {
      this.resolveFailed = true;
      this.syncHeader();
      this.body.textContent = "";
      this.body.append(missingCard("固定引用不可用。"));
      return;
    }
    try {
      const namePromise = host.snippets.getSnippetName
        ? Promise.resolve(host.snippets.getSnippetName(snippetId)).catch(
            () => null,
          )
        : Promise.resolve(null);
      const [snippet, lookedUpName] = await Promise.all([
        host.snippets.getSnippetRevision(snippetId, host.locale, revision),
        namePromise,
      ]);
      if (generation !== this.generation) return;
      if (typeof snippet?.name === "string" && snippet.name.trim()) {
        this.resolvedName = snippet.name.trim();
      } else if (typeof lookedUpName === "string" && lookedUpName.trim()) {
        this.resolvedName = lookedUpName.trim();
      }
      if (!snippet || !Array.isArray(snippet.body?.content)) {
        this.resolveFailed = true;
        this.syncHeader();
        this.body.textContent = "";
        this.body.append(missingCard("固定引用不可用。"));
        return;
      }
      const normalizedDoc = toKdocDocument(snippet.body);
      const prepared = await prepareKdocPreview(
        normalizedDoc.content as KDocNode[],
        host,
      );
      if (generation !== this.generation) {
        prepared.release();
        return;
      }
      this.release = prepared.release;
      this.resolvedBody =
        normalizedDoc.content.length > 0 ? normalizedDoc : null;
      this.resolveFailed = this.resolvedBody === null;
      this.syncHeader();
      this.body.innerHTML = prepared.html;
    } catch {
      if (generation !== this.generation) return;
      this.resolvedBody = null;
      this.resolveFailed = true;
      this.syncHeader();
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
    this.syncHeader();
    if (changed) void this.resolve();
    return true;
  }

  destroy() {
    this.unsubscribePerm();
    this.generation += 1;
    this.release?.();
    this.release = null;
  }

  stopEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null;
    if (!target) return false;
    // Links inside the expanded body are visual references, not navigation;
    // header action buttons own their own pointer/click interaction.
    return (
      target.closest("a") !== null ||
      target.closest(".kdoc-snippet-actions") !== null
    );
  }

  ignoreMutation(): boolean {
    return true;
  }
}

const excerptText = (nodes: KDocNode[] | undefined): string => {
  let text = "";
  for (const node of nodes ?? []) {
    if (node.type === "text") text += node.text ?? "";
    else if (node.type === "hardBreak") text += " ";
    if (node.content) text += excerptText(node.content);
  }
  return text;
};

const sourceLabel = (source: "live" | "draft" | "approved" | undefined) =>
  source === "approved"
    ? "已批准修订"
    : source === "draft"
      ? "最新草稿"
      : source === "live"
        ? "当前草稿"
        : "";

/** Only one reference popover may be open at a time. */
let closeActiveRefPopover: (() => void) | null = null;

interface DocumentRefSchedulerMember {
  refreshMs: number;
  refresh(): void;
  scroll(event: Event): void;
  resize(): void;
}

/**
 * P8-T019: one process-wide timer + five listeners for every documentRef
 * NodeView. Previously each of the N nodes installed its own interval and six
 * global listeners (30 refs = 30 intervals + 180 listeners).
 */
class DocumentRefScheduler {
  private members = new Set<DocumentRefSchedulerMember>();
  private timer: number | undefined;
  private listening = false;
  private intervalMs = 0;

  get membersCount(): number {
    return this.members.size;
  }

  get isListening(): boolean {
    return this.listening;
  }

  get interval(): number {
    return this.intervalMs;
  }

  add(member: DocumentRefSchedulerMember) {
    this.members.add(member);
    this.install();
    this.reschedule();
  }

  remove(member: DocumentRefSchedulerMember) {
    this.members.delete(member);
    if (this.members.size === 0) this.teardown();
    else this.reschedule();
  }

  private install() {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener("focus", this.refreshAll);
    window.addEventListener("offline", this.refreshAll);
    window.addEventListener("online", this.refreshAll);
    window.addEventListener("resize", this.resizeAll);
    document.addEventListener("visibilitychange", this.visibility);
    document.addEventListener("scroll", this.scrollAll, true);
  }

  private teardown() {
    if (!this.listening) return;
    this.listening = false;
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.intervalMs = 0;
    window.removeEventListener("focus", this.refreshAll);
    window.removeEventListener("offline", this.refreshAll);
    window.removeEventListener("online", this.refreshAll);
    window.removeEventListener("resize", this.resizeAll);
    document.removeEventListener("visibilitychange", this.visibility);
    document.removeEventListener("scroll", this.scrollAll, true);
  }

  private reschedule() {
    let min = Number.POSITIVE_INFINITY;
    for (const member of this.members) {
      if (member.refreshMs > 0) min = Math.min(min, member.refreshMs);
    }
    if (!Number.isFinite(min)) min = 60_000;
    if (this.intervalMs === min) return;
    window.clearInterval(this.timer);
    this.intervalMs = min;
    // Background tabs stay paused; visibilitychange refreshes once on return.
    this.timer = window.setInterval(() => {
      if (!document.hidden) this.refreshAll();
    }, min);
  }

  private refreshAll = () => {
    for (const member of this.members) member.refresh();
  };

  private resizeAll = () => {
    for (const member of this.members) member.resize();
  };

  private scrollAll = (event: Event) => {
    for (const member of this.members) member.scroll(event);
  };

  private visibility = () => {
    if (!document.hidden) this.refreshAll();
  };
}

const documentRefScheduler = new DocumentRefScheduler();

/** Test/diagnostic snapshot: one scheduler total, regardless of ref count. */
export function documentRefSchedulerStats(): {
  members: number;
  listening: boolean;
  intervalMs: number;
} {
  return {
    members: documentRefScheduler.membersCount,
    listening: documentRefScheduler.isListening,
    intervalMs: documentRefScheduler.interval,
  };
}

/**
 * Coalesce concurrent resolutions of the same document/block. Results are
 * cached only while in flight, so a later refresh can retry a failure.
 */
const inFlightDocumentRefResolves = new Map<
  string,
  Promise<KdocDocumentReferenceResolution>
>();

function resolveDocumentRefShared(
  host: KdocPreviewHost,
  documentId: string,
  blockId: string | undefined,
  locale: string,
): Promise<KdocDocumentReferenceResolution> {
  const references = host.documentReferences;
  if (!references) {
    return Promise.reject(new Error("documentReferences unavailable"));
  }
  const key = `${locale}|${documentId}|${blockId ?? ""}`;
  const existing = inFlightDocumentRefResolves.get(key);
  if (existing) return existing;
  const pending = references.resolve(
    documentId,
    blockId,
    new AbortController().signal,
  );
  const tracked = pending.finally(() => {
    if (inFlightDocumentRefResolves.get(key) === tracked) {
      inFlightDocumentRefResolves.delete(key);
    }
  });
  inFlightDocumentRefResolves.set(key, tracked);
  return tracked;
}

/**
 * KDoc documentRef: one referenced-block marker. Click, keyboard focus and tap
 * open the frozen (or live/draft) target block in a floating layer; hover is
 * only a visual affordance. Closing restores focus to the marker. Editing
 * actions stay inside the popover and are hidden in read-only preview.
 */
export class DocumentRefNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private hostRef: KdocPreviewHostRef;
  private view: EditorView;
  private title: HTMLElement;
  private preview: HTMLElement;
  private badge: HTMLElement;
  private trigger: HTMLButtonElement | null = null;
  private popover: HTMLElement | null = null;
  private popoverTitle: HTMLElement | null = null;
  private popoverSource: HTMLElement | null = null;
  private popoverWarning: HTMLElement | null = null;
  private popoverBody: HTMLElement | null = null;
  private openButton?: HTMLButtonElement;
  private retryButton?: HTMLButtonElement;
  private requestGeneration = 0;
  private destroyed = false;
  private schedulerMember: DocumentRefSchedulerMember | null = null;
  private pointerActive = false;
  private pointerReset?: number;
  private openReason: "focus" | "click" | null = null;
  private getPos: (() => number | undefined) | undefined;

  constructor(
    props: {
      node: ProseMirrorNode;
      view: EditorView;
      getPos?: () => number | undefined;
    },
    hostRef: KdocPreviewHostRef,
  ) {
    this.node = props.node;
    this.view = props.view;
    this.getPos = props.getPos;
    this.hostRef = hostRef;
    const managed = hostRef.current?.documentReferences;
    this.dom = document.createElement("div");
    this.dom.className = "kdoc-ref-wrapper";
    this.dom.setAttribute("contenteditable", "false");
    this.applyBlockId();

    this.badge = document.createElement("span");
    this.badge.className = "kdoc-ref-badge";
    this.badge.textContent = "段落引用";
    this.title = document.createElement("span");
    this.title.className = "kdoc-ref-title";
    this.preview = document.createElement("span");
    this.preview.className = "kdoc-ref-preview";

    if (managed) {
      this.trigger = document.createElement("button");
      this.trigger.type = "button";
      this.trigger.className = "kdoc-ref-marker";
      this.trigger.setAttribute("aria-haspopup", "dialog");
      this.trigger.setAttribute("aria-expanded", "false");
      const text = document.createElement("span");
      text.className = "kdoc-ref-text";
      text.append(this.title, this.preview);
      const arrow = document.createElement("span");
      arrow.className = "kdoc-ref-arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "⌄";
      this.trigger.append(this.badge, text, arrow);
      this.popover = this.buildPopover();
      this.dom.append(this.trigger, this.popover);
      this.trigger.addEventListener("click", (event) => {
        event.preventDefault();
        // Pointer press focuses the marker before the click; the focusin
        // opener must not turn into an immediate close on the same gesture.
        const pointerOwned = this.pointerActive;
        this.clearPointer();
        if (this.popover?.hidden) this.open(false, "click");
        else if (this.openReason === "focus" && pointerOwned)
          this.openReason = "click";
        else this.close(false);
      });
      this.dom.addEventListener("pointerdown", this.markPointer);
      this.dom.addEventListener("focusin", () => {
        if (this.pointerActive) return;
        this.open(false, "focus");
      });
      this.dom.addEventListener("focusout", () => {
        window.setTimeout(() => {
          if (this.dom.contains(getActiveElementInRoot(this.dom))) return;
          this.close(false);
        }, 0);
      });
      this.dom.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          this.close(true);
        }
      });
      document.addEventListener("pointerdown", this.outsidePointer, true);
      this.schedulerMember = {
        refreshMs: managed.refreshMs,
        refresh: this.revalidate,
        scroll: this.onScroll,
        resize: this.onResize,
      };
      documentRefScheduler.add(this.schedulerMember);
    } else {
      const marker = document.createElement("div");
      marker.className = "kdoc-ref-marker kdoc-ref-static";
      marker.append(this.badge, this.title);
      this.dom.append(marker);
    }
    void this.resolve(true);
  }

  private buildPopover() {
    const popover = document.createElement("div");
    popover.className = "kdoc-ref-popover";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "引用内容");
    popover.tabIndex = -1;
    popover.hidden = true;

    const head = document.createElement("div");
    head.className = "kdoc-ref-popover-head";
    this.popoverTitle = document.createElement("span");
    this.popoverTitle.className = "kdoc-ref-popover-title";
    this.popoverSource = document.createElement("span");
    this.popoverSource.className = "kdoc-ref-source";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "kdoc-ref-close";
    close.setAttribute("aria-label", "关闭引用浮层");
    close.textContent = "×";
    close.addEventListener("click", () => this.close(true));
    head.append(this.popoverTitle, this.popoverSource, close);

    this.popoverWarning = document.createElement("p");
    this.popoverWarning.className = "kdoc-ref-warning";
    this.popoverWarning.hidden = true;

    this.popoverBody = document.createElement("div");
    this.popoverBody.className = "kdoc-ref-popover-body kdoc-body";

    const actions = document.createElement("div");
    actions.className = "kdoc-ref-actions";
    this.retryButton = this.button("重试读取", () => void this.resolve(true));
    this.retryButton.hidden = true;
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
      this.retryButton,
      this.openButton,
      this.button("更换目标", () => this.edit("replace"), true),
      this.button("移除引用", () => this.edit("remove"), true),
    );
    popover.append(head, this.popoverWarning, this.popoverBody, actions);
    return popover;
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
    if (!isBlockEditableInView(this.view, this.getPos)) return;
    const id = attrString(this.node.attrs, "id");
    if (id) this.hostRef.current?.documentReferences?.[action](id);
  }

  private applyBlockId() {
    const id = attrString(this.node.attrs, "id");
    if (id) this.dom.setAttribute("data-block-id", id);
    else this.dom.removeAttribute("data-block-id");
  }

  private markPointer = () => {
    this.pointerActive = true;
    if (this.pointerReset !== undefined) window.clearTimeout(this.pointerReset);
    // Cover the whole gesture: touch focuses after touchend and only then
    // synthesizes the click, so a single macrotask is not enough.
    this.pointerReset = window.setTimeout(() => {
      this.pointerActive = false;
      this.pointerReset = undefined;
    }, 1500);
  };

  private clearPointer = () => {
    this.pointerActive = false;
    if (this.pointerReset !== undefined) {
      window.clearTimeout(this.pointerReset);
      this.pointerReset = undefined;
    }
  };

  private setOpen(open: boolean) {
    if (!this.popover || !this.trigger) return;
    if (open) {
      if (closeActiveRefPopover && closeActiveRefPopover !== this.closePopover)
        closeActiveRefPopover();
      closeActiveRefPopover = this.closePopover;
      this.popover.hidden = false;
      this.trigger.setAttribute("aria-expanded", "true");
      positionKdocPopover(this.popover, this.trigger);
    } else {
      this.popover.hidden = true;
      this.trigger.setAttribute("aria-expanded", "false");
      resetKdocPopoverPosition(this.popover);
      this.openReason = null;
      if (closeActiveRefPopover === this.closePopover)
        closeActiveRefPopover = null;
    }
  }

  private closePopover = () => this.setOpen(false);

  private open(restoreFocus: boolean, reason: "focus" | "click" = "click") {
    if (!this.popover) return;
    if (this.popover.hidden) {
      this.openReason = reason;
      this.setOpen(true);
    }
    if (restoreFocus) this.trigger?.focus();
  }

  private close(restoreFocus: boolean) {
    if (!this.popover) return;
    const wasOpen = !this.popover.hidden;
    this.setOpen(false);
    // Restoring focus must not scroll the editor back to the marker; that is
    // the visible jump users hit after closing a layer further down the page.
    if (wasOpen && restoreFocus) this.trigger?.focus({ preventScroll: true });
  }

  private outsidePointer = (event: PointerEvent) => {
    if (!isEventInsideNode(event, this.dom)) this.close(false);
  };

  // A fixed layer must stay anchored to its marker while the editor scroller
  // moves. Reposition instead of closing (closing would swallow the popover
  // actions); a marker that leaves the viewport closes its layer. Scrolling the
  // excerpt body itself is reading, not navigation.
  private onScroll = (event: Event) => {
    if (!this.popover || this.popover.hidden) return;
    if (isInsideKdocPopover(event.target)) return;
    repositionOpenKdocPopovers(this.dom);
  };

  private onResize = () => repositionOpenKdocPopovers(this.dom);

  private revalidate = () => {
    void this.resolve(true);
  };

  private async resolve(clear: boolean) {
    if (this.destroyed) return;
    const generation = ++this.requestGeneration;
    const isStale = () =>
      this.destroyed || generation !== this.requestGeneration;
    const documentId = attrString(this.node.attrs, "documentId");
    const blockId = attrString(this.node.attrs, "blockId") || undefined;
    const host = this.hostRef.current;
    const unavailable = "目标不可用或不可见";
    if (!host || !documentId) return;
    if (host.documentReferences && !blockId) {
      this.title.textContent = "引用缺少目标块";
      this.preview.textContent = "请更换目标；整篇文档卡片已不再支持。";
      if (this.badge) this.badge.textContent = "引用不可用";
      if (this.retryButton) this.retryButton.hidden = true;
      if (this.openButton) this.openButton.disabled = true;
      if (this.popoverTitle) this.popoverTitle.textContent = "";
      if (this.popoverSource) this.popoverSource.textContent = "";
      if (this.popoverWarning) this.popoverWarning.hidden = true;
      if (this.popoverBody) {
        this.popoverBody.textContent = "";
        this.popoverBody.append(
          missingCard("引用缺少目标块，请更换目标。整篇文档卡片已不再支持。"),
        );
      }
      return;
    }
    if (host.documentReferences && (clear || document.hidden)) {
      this.title.textContent = document.hidden ? "" : "正在读取引用…";
      this.preview.textContent = "";
      if (this.openButton) this.openButton.disabled = true;
      if (document.hidden) return;
    } else if (!host.documentReferences) {
      this.title.textContent = documentId;
    }
    try {
      if (host.documentReferences) {
        const result = await resolveDocumentRefShared(
          host,
          documentId,
          blockId,
          host.locale,
        );
        if (isStale()) return;
        if (result.issue) {
          this.title.textContent = result.title || unavailable;
          this.preview.textContent = result.issue;
          if (this.badge) this.badge.textContent = "引用不可用";
          if (this.retryButton) this.retryButton.hidden = false;
          if (this.popoverTitle) this.popoverTitle.textContent = "";
          if (this.popoverSource) this.popoverSource.textContent = "";
          if (this.popoverWarning) this.popoverWarning.hidden = true;
          if (this.popoverBody) {
            this.popoverBody.textContent = "";
            this.popoverBody.append(
              missingCard(result.title ? result.issue : unavailable),
            );
          }
          if (this.openButton) this.openButton.disabled = true;
          return;
        }
        this.title.textContent = result.title;
        if (this.badge) this.badge.textContent = "段落引用";
        if (this.retryButton) this.retryButton.hidden = true;
        if (this.openButton) this.openButton.disabled = false;
        const excerpt = result.excerpt;
        this.preview.textContent = excerpt
          ? excerptText(excerpt.content).trim().slice(0, 140) ||
            "（无文字内容）"
          : "";
        if (this.popoverTitle) this.popoverTitle.textContent = result.title;
        if (this.popoverSource) {
          this.popoverSource.textContent = excerpt
            ? `${sourceLabel(excerpt.source)} · ${excerpt.locale}`
            : "";
        }
        if (this.popoverWarning) {
          this.popoverWarning.textContent = result.warning ?? "";
          this.popoverWarning.hidden = !result.warning;
        }
        if (this.popoverBody) {
          this.popoverBody.textContent = "";
          if (excerpt) {
            const template = document.createElement("template");
            const excerptLocale = excerpt.locale || host.locale;
            template.innerHTML = renderKdocHtml(excerpt.content, {
              emitIds: false,
              labels: excerptLocale
                ? kdocUiLabels(excerptLocale)
                : KDOC_ZH_LABELS,
            });
            // The popover is a nested preview: its blocks must not join the
            // editor's global [data-block-id] lookup space.
            for (const el of template.content.querySelectorAll(
              "[data-block-id]",
            ))
              el.removeAttribute("data-block-id");
            this.popoverBody.append(template.content);
          } else {
            this.popoverBody.append(missingCard("引用内容不可用。"));
          }
        }
        if (this.popover) {
          this.popover.setAttribute(
            "aria-label",
            result.title ? `引用内容：${result.title}` : "引用内容",
          );
        }
      } else {
        const result = await host.documentTitles.getDocumentTitle(
          documentId,
          host.locale,
        );
        if (!isStale() && result) this.title.textContent = result.title;
      }
    } catch {
      if (isStale() || !host.documentReferences) return;
      this.title.textContent = unavailable;
      this.preview.textContent = "目标不可用或不可见";
      if (this.badge) this.badge.textContent = "引用不可用";
      if (this.retryButton) this.retryButton.hidden = false;
      if (this.openButton) this.openButton.disabled = true;
      if (this.popoverBody) {
        this.popoverBody.textContent = "";
        this.popoverBody.append(missingCard(unavailable));
      }
      if (this.popoverWarning) this.popoverWarning.hidden = true;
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
    this.destroyed = true;
    this.clearPointer();
    if (this.schedulerMember) documentRefScheduler.remove(this.schedulerMember);
    this.schedulerMember = null;
    document.removeEventListener("pointerdown", this.outsidePointer, true);
    if (closeActiveRefPopover === this.closePopover)
      closeActiveRefPopover = null;
  }

  stopEvent(event: Event): boolean {
    return event.target instanceof Node && this.dom.contains(event.target);
  }

  ignoreMutation(): boolean {
    return true;
  }
}

/**
 * KDoc apiRef: renders an endpoint card when the host provides an API contract
 * operation resolver, falling back to the standard missing card otherwise.
 */
export class ApiRefNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private hostRef: KdocPreviewHostRef;
  private generation = 0;

  constructor(
    props: { node: ProseMirrorNode; view?: EditorView },
    hostRef: KdocPreviewHostRef,
  ) {
    this.node = props.node;
    this.hostRef = hostRef;
    this.dom = document.createElement("div");
    this.dom.setAttribute("contenteditable", "false");
    this.dom.setAttribute("data-node", "apiRef");
    this.applyAttrs();
    void this.resolve();
  }

  private applyAttrs() {
    const id = this.node.attrs.id;
    if (typeof id === "string") this.dom.setAttribute("data-block-id", id);
    else this.dom.removeAttribute("data-block-id");
    const apiDefinitionId = attrString(this.node.attrs, "apiDefinitionId");
    const operationId = attrString(this.node.attrs, "operationId");
    if (apiDefinitionId) {
      this.dom.setAttribute("data-api-definition-id", apiDefinitionId);
    } else {
      this.dom.removeAttribute("data-api-definition-id");
    }
    if (operationId) {
      this.dom.setAttribute("data-operation-id", operationId);
    } else {
      this.dom.removeAttribute("data-operation-id");
    }
  }

  private renderFallback() {
    this.dom.className = "kdoc-missing";
    this.dom.textContent = "API 引用阅读将在 Developer Portal 阶段开放。";
  }

  private renderCard(resolved: {
    apiDefinitionId: string;
    operationId: string;
    method?: string;
    path?: string;
    summary?: string;
    apiName?: string;
  }) {
    this.dom.className = "kdoc-ref-card";
    this.dom.textContent = "";

    const badge = document.createElement("span");
    badge.className = "kdoc-ref-badge";
    badge.textContent = (resolved.method ?? "").trim().toUpperCase() || "API";

    const title = document.createElement("span");
    title.className = "kdoc-ref-title";

    const pathCode = document.createElement("code");
    pathCode.textContent = resolved.path?.trim() || resolved.operationId;
    title.append(pathCode);

    const metaParts: string[] = [];
    if (resolved.path?.trim() && resolved.operationId) {
      metaParts.push(resolved.operationId);
    }
    if (resolved.summary?.trim()) {
      metaParts.push(resolved.summary.trim());
    }
    if (metaParts.length > 0) {
      title.append(` · ${metaParts.join(" — ")}`);
    }

    this.dom.append(badge, title);
  }

  private async resolve() {
    const generation = ++this.generation;
    const resolver = this.hostRef.current?.apiRefs;
    const apiDefinitionId = attrString(this.node.attrs, "apiDefinitionId");
    const operationId = attrString(this.node.attrs, "operationId");
    if (!resolver || !apiDefinitionId || !operationId) {
      this.renderFallback();
      return;
    }
    try {
      const resolved = await resolver.resolve(apiDefinitionId, operationId);
      if (generation !== this.generation) return;
      if (!resolved) {
        this.renderFallback();
        return;
      }
      this.renderCard(resolved);
    } catch {
      if (generation !== this.generation) return;
      this.renderFallback();
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "apiRef") return false;
    const changed =
      node.attrs.apiDefinitionId !== this.node.attrs.apiDefinitionId ||
      node.attrs.operationId !== this.node.attrs.operationId;
    this.node = node;
    this.applyAttrs();
    if (changed) void this.resolve();
    return true;
  }

  ignoreMutation(): boolean {
    return true;
  }
}

const INCLUDE_UNAVAILABLE_LABELS: Record<
  NonNullable<KdocDocumentIncludeResolution["unavailableReason"]>,
  string
> = {
  missing: "引用的文档或内容不存在。",
  forbidden: "无权查看引用的内容。",
  cycle: "检测到循环引用，已停止展开。",
  max_depth: `引用嵌套超过 ${MAX_INCLUDE_DEPTH} 层，已停止展开。`,
  error: "引用内容加载失败。",
};

function neutralIncludeCard(
  reason?: KdocDocumentIncludeResolution["unavailableReason"],
): HTMLElement {
  const card = missingCard(
    reason
      ? (INCLUDE_UNAVAILABLE_LABELS[reason] ?? INCLUDE_UNAVAILABLE_LABELS.error)
      : INCLUDE_UNAVAILABLE_LABELS.missing,
  );
  card.setAttribute("data-include-unavailable", reason ?? "missing");
  return card;
}

function renderKdocSliceFragment(
  nodes: readonly KDocNode[],
  locale: string,
): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = renderKdocHtml([...nodes], {
    emitIds: false,
    emitBlockIds: false,
    labels: locale ? kdocUiLabels(locale) : KDOC_ZH_LABELS,
  });
  for (const el of template.content.querySelectorAll("[data-block-id]")) {
    el.removeAttribute("data-block-id");
  }
  return template.content;
}

/**
 * KDoc documentInclude: read-only recursive cross-document expansion with
 * lightweight source header (title, live/pinned badge, open callback),
 * 16-level recursion cap, ancestor-stack cycle detection, neutral `.kdoc-missing`
 * placeholders and live permission attribute sync.
 */
export class DocumentIncludeNodeView {
  dom: HTMLElement;
  private node: ProseMirrorNode;
  private view?: EditorView;
  private getPos?: () => number | undefined;
  private hostRef: KdocPreviewHostRef;
  private generation = 0;
  private destroyed = false;
  private abortController: AbortController | null = null;
  private unsubscribePermission: (() => void) | null = null;

  constructor(
    props: {
      node: ProseMirrorNode;
      view?: EditorView;
      getPos?: () => number | undefined;
    },
    hostRef: KdocPreviewHostRef,
  ) {
    this.node = props.node;
    this.view = props.view;
    this.getPos = props.getPos;
    this.hostRef = hostRef;

    this.dom = document.createElement("div");
    this.dom.className = "kdoc-include";
    this.dom.setAttribute("contenteditable", "false");
    this.dom.setAttribute("data-node", "documentInclude");

    this.applyNodeAttrs();
    this.syncPermissionAttrs();
    if (this.view) {
      this.unsubscribePermission = subscribeBlockPermissionSync(
        this.view,
        () => {
          this.syncPermissionAttrs();
        },
      );
    }
    void this.resolveAndRender();
  }

  private applyNodeAttrs() {
    const id = this.node.attrs.id;
    if (typeof id === "string" && id)
      this.dom.setAttribute("data-block-id", id);
    else this.dom.removeAttribute("data-block-id");

    const target = readDocumentIncludeTarget(
      this.node.attrs as Record<string, unknown>,
    );
    if (target?.documentId) {
      this.dom.setAttribute("data-document-id", target.documentId);
    } else {
      this.dom.removeAttribute("data-document-id");
    }
    if (target?.blockId) {
      this.dom.setAttribute("data-include-block-id", target.blockId);
    } else {
      this.dom.removeAttribute("data-include-block-id");
    }
    if (target?.revision !== undefined) {
      this.dom.setAttribute("data-revision", String(target.revision));
    } else {
      this.dom.removeAttribute("data-revision");
    }
    if (target && target.headingOffset > 0) {
      this.dom.setAttribute(
        "data-heading-offset",
        String(target.headingOffset),
      );
    } else {
      this.dom.removeAttribute("data-heading-offset");
    }
  }

  private syncPermissionAttrs() {
    const view = this.view;
    if (!view || !view.state) {
      const editable = isBlockEditableInView(view, this.getPos);
      this.dom.setAttribute("data-perm-edit", String(editable));
      this.dom.setAttribute("data-perm-delete", String(editable));
      this.dom.setAttribute("data-perm-move", String(editable));
      return;
    }
    let pos: number | undefined;
    try {
      pos = this.getPos?.();
    } catch {
      pos = undefined;
    }
    const blockId =
      typeof this.node.attrs.id === "string" ? this.node.attrs.id : "";
    const pluginState = blockPermissionPluginKey.getState(view.state);
    const perm =
      typeof pos === "number"
        ? resolveBlockPermissionAt(view.state, pos)
        : blockId &&
            pluginState &&
            Object.hasOwn(pluginState.permissions, blockId)
          ? pluginState.permissions[blockId]
          : null;
    const canEdit = Boolean(view.editable && (perm ? perm.edit : true));
    const canDelete = Boolean(view.editable && (perm ? perm.delete : true));
    const canMove = Boolean(view.editable && (perm ? perm.move : true));
    this.dom.setAttribute("data-perm-edit", String(canEdit));
    this.dom.setAttribute("data-perm-delete", String(canDelete));
    this.dom.setAttribute("data-perm-move", String(canMove));
    if (!canEdit) this.dom.setAttribute("data-kdoc-readonly", "true");
    else this.dom.removeAttribute("data-kdoc-readonly");
  }

  private renderUnavailable(
    container: HTMLElement,
    reason?: KdocDocumentIncludeResolution["unavailableReason"],
  ) {
    container.replaceChildren(neutralIncludeCard(reason));
  }

  private buildHeader(
    target: { documentId: string; blockId?: string; revision?: number },
    resolved: KdocDocumentIncludeResolution,
    host: KdocPreviewHost,
  ): HTMLElement {
    const head = document.createElement("div");
    head.className = "kdoc-include-head";
    head.setAttribute("contenteditable", "false");

    const title = document.createElement("span");
    title.className = "kdoc-include-title";
    title.textContent = resolved.title || target.documentId;
    head.append(title);

    const badge = document.createElement("span");
    const isPinned = target.revision !== undefined || !resolved.isLive;
    const rev = resolved.resolvedRevision ?? target.revision;
    badge.className = `kdoc-include-badge${isPinned ? " is-pinned" : " is-live"}`;
    badge.setAttribute("data-include-mode", isPinned ? "pinned" : "live");
    badge.textContent = isPinned
      ? rev !== undefined
        ? `基线 v${rev}`
        : "基线"
      : rev !== undefined
        ? `实时 · v${rev}`
        : "实时";
    head.append(badge);

    if (host.documentIncludes?.onOpenIncludedDocument) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "kdoc-include-open";
      openBtn.textContent = "打开源文档";
      openBtn.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      openBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        host.documentIncludes?.onOpenIncludedDocument?.({
          documentId: target.documentId,
          ...(target.blockId ? { blockId: target.blockId } : {}),
          ...(target.revision !== undefined
            ? { revision: target.revision }
            : {}),
        });
      });
      head.append(openBtn);
    }

    return head;
  }

  private async resolveBranch(
    attrs: Record<string, unknown>,
    guard: IncludeRecursionGuard,
    host: KdocPreviewHost,
    signal: AbortSignal,
    collectedEntries: DocumentIncludeCacheEntry[],
    isStale: () => boolean,
  ): Promise<HTMLElement | DocumentFragment> {
    const target = readDocumentIncludeTarget(attrs);
    if (!target) {
      return neutralIncludeCard("missing");
    }
    const blocked = checkIncludeGuardViolation(
      target,
      guard,
      MAX_INCLUDE_DEPTH,
    );
    if (blocked) {
      collectedEntries.push({
        key: target.refKey,
        documentId: target.documentId,
        ...(target.blockId ? { blockId: target.blockId } : {}),
        ...(target.revision !== undefined ? { revision: target.revision } : {}),
        content: [],
        isLive: target.revision === undefined,
        unavailableReason: blocked,
      });
      return neutralIncludeCard(blocked);
    }
    const includeHost = host.documentIncludes;
    if (!includeHost) {
      return neutralIncludeCard("missing");
    }
    let resolved: KdocDocumentIncludeResolution | null = null;
    try {
      resolved = await includeHost.resolveInclude({
        documentId: target.documentId,
        ...(target.blockId ? { blockId: target.blockId } : {}),
        ...(target.revision !== undefined ? { revision: target.revision } : {}),
        locale: host.locale,
        signal,
      });
    } catch {
      if (isStale()) return document.createDocumentFragment();
      collectedEntries.push({
        key: target.refKey,
        documentId: target.documentId,
        ...(target.blockId ? { blockId: target.blockId } : {}),
        ...(target.revision !== undefined ? { revision: target.revision } : {}),
        content: [],
        isLive: target.revision === undefined,
        unavailableReason: "error",
      });
      return neutralIncludeCard("error");
    }
    if (isStale()) return document.createDocumentFragment();
    if (!resolved || resolved.unavailableReason) {
      const reason = resolved?.unavailableReason ?? "missing";
      collectedEntries.push({
        key: target.refKey,
        documentId: target.documentId,
        ...(target.blockId ? { blockId: target.blockId } : {}),
        ...(target.revision !== undefined ? { revision: target.revision } : {}),
        content: [],
        isLive: target.revision === undefined,
        unavailableReason: reason,
      });
      return neutralIncludeCard(reason);
    }
    collectedEntries.push({
      key: target.refKey,
      documentId: target.documentId,
      ...(target.blockId ? { blockId: target.blockId } : {}),
      ...(target.revision !== undefined ? { revision: target.revision } : {}),
      title: resolved.title,
      content: resolved.content,
      ...(resolved.resolvedRevision !== undefined
        ? { resolvedRevision: resolved.resolvedRevision }
        : {}),
      isLive: resolved.isLive,
    });

    const childGuard = advanceIncludeRecursionGuard(guard, target);
    const body = document.createElement("div");
    body.className = "kdoc-include-body";

    let pending: KDocNode[] = [];
    const flushPending = () => {
      if (pending.length === 0) return;
      body.append(renderKdocSliceFragment(pending, host.locale));
      pending = [];
    };

    for (const child of resolved.content) {
      if (child.type === "documentInclude") {
        flushPending();
        const nestedWrapper = document.createElement("div");
        nestedWrapper.className = "kdoc-include is-nested";
        nestedWrapper.setAttribute("contenteditable", "false");
        nestedWrapper.setAttribute("data-node", "documentInclude");
        const childAttrs = (child.attrs ?? {}) as Record<string, unknown>;
        const childTarget = readDocumentIncludeTarget(childAttrs);
        if (childTarget?.documentId) {
          nestedWrapper.setAttribute(
            "data-document-id",
            childTarget.documentId,
          );
        }
        const nestedContent = await this.resolveBranch(
          childAttrs,
          childGuard,
          host,
          signal,
          collectedEntries,
          isStale,
        );
        if (isStale()) return document.createDocumentFragment();
        nestedWrapper.append(nestedContent);
        body.append(nestedWrapper);
      } else {
        pending.push(child);
      }
    }
    flushPending();

    const fragment = document.createDocumentFragment();
    fragment.append(this.buildHeader(target, resolved, host), body);
    return fragment;
  }

  private async resolveAndRender() {
    const generation = ++this.generation;
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;
    const isStale = () =>
      this.destroyed ||
      controller.signal.aborted ||
      generation !== this.generation;

    const host = this.hostRef.current;
    if (!host?.documentIncludes) {
      this.renderUnavailable(this.dom, "missing");
      return;
    }

    const collectedEntries: DocumentIncludeCacheEntry[] = [];
    const content = await this.resolveBranch(
      this.node.attrs as Record<string, unknown>,
      createIncludeRecursionGuard(0),
      host,
      controller.signal,
      collectedEntries,
      isStale,
    );
    if (isStale()) return;

    this.dom.replaceChildren(content);
    this.syncPermissionAttrs();

    if (
      collectedEntries.length > 0 &&
      this.view &&
      !this.view.isDestroyed &&
      this.view.state
    ) {
      try {
        const tr = this.view.state.tr
          .setMeta(DOCUMENT_INCLUDE_UPDATE_META, { entries: collectedEntries })
          .setMeta("addToHistory", false);
        this.view.dispatch(tr);
      } catch {
        // Ignore transient dispatch errors during teardown.
      }
    }
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "documentInclude") return false;
    const changed =
      node.attrs.documentId !== this.node.attrs.documentId ||
      node.attrs.blockId !== this.node.attrs.blockId ||
      node.attrs.revision !== this.node.attrs.revision ||
      node.attrs.headingOffset !== this.node.attrs.headingOffset;
    this.node = node;
    this.applyNodeAttrs();
    this.syncPermissionAttrs();
    if (changed) void this.resolveAndRender();
    return true;
  }

  destroy() {
    this.destroyed = true;
    this.abortController?.abort();
    this.abortController = null;
    this.unsubscribePermission?.();
    this.unsubscribePermission = null;
  }

  stopEvent(event: Event): boolean {
    return event.target instanceof Node && this.dom.contains(event.target);
  }

  ignoreMutation(): boolean {
    return true;
  }
}
