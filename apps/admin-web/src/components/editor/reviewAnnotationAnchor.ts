import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { kdocToTiptap, type KDocDocument } from "@docfabric/kdoc-tiptap";
import {
  editorExtensions,
  extractAnnotationAnchorFromSelection,
  resolveAnnotationAnchors,
  type AnnotationClickHit,
  type ExtractAnnotationAnchorResult,
  type ResolvedAnnotationAnchor,
} from "@docfabric/kdoc-editor/core";
import type { DocumentAnnotationThread } from "../../services/annotationService.ts";

let cachedReviewSchema: Schema | null = null;

function getReviewSchema(): Schema {
  if (!cachedReviewSchema) {
    cachedReviewSchema = getSchema(editorExtensions);
  }
  return cachedReviewSchema;
}

/**
 * Converts a KDoc document body into a read-only ProseMirror node tree so the
 * review full-text surface shares the exact same anchor resolution & extraction
 * semantics as `KdocEditor`.
 */
export function buildReviewProseMirrorDoc(
  body:
    | KDocDocument
    | { schema: "kdoc"; version: 1; type: "document"; content: unknown[] }
    | null
    | undefined,
): ProseMirrorNode | null {
  if (!body) return null;
  const converted = kdocToTiptap(body as KDocDocument);
  if (!converted.ok) return null;
  try {
    return getReviewSchema().nodeFromJSON(converted.value);
  } catch {
    return null;
  }
}

export function resolveReviewAnnotationAnchors(
  pmDoc: ProseMirrorNode | null,
  threads: readonly DocumentAnnotationThread[],
): ResolvedAnnotationAnchor<DocumentAnnotationThread>[] {
  if (!pmDoc || threads.length === 0) return [];
  return resolveAnnotationAnchors(pmDoc, threads);
}

interface PmBlockLookup {
  node: ProseMirrorNode;
  pos: number;
}

function findPmBlockById(
  pmDoc: ProseMirrorNode,
  blockId: string,
): PmBlockLookup | null {
  let found: PmBlockLookup | null = null;
  pmDoc.descendants((node, pos) => {
    if (found) return false;
    if (node.isBlock && node.attrs?.id === blockId) {
      found = { node, pos };
      return false;
    }
    return true;
  });
  return found;
}

function inlineNodeLinearText(node: ProseMirrorNode): string {
  if (node.isText) return node.text ?? "";
  if (node.type.name === "hardBreak") return "\n";
  if (node.type.name === "inlineMath") {
    const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
    return `$${latex}$`;
  }
  if (node.type.name === "mention") return "@";
  return "";
}

function pmPosFromBlockTextOffset(
  block: PmBlockLookup,
  targetOffset: number,
): number {
  const clampedTarget = Math.max(0, targetOffset);
  let textCursor = 0;
  let resultPos = block.pos + 1;
  let resolved = false;

  block.node.forEach((child, offsetInContent) => {
    if (resolved) return;
    const childPmStart = block.pos + 1 + offsetInContent;
    if (!child.isInline) return;

    if (child.isText) {
      const len = (child.text ?? "").length;
      if (clampedTarget <= textCursor + len) {
        resultPos = childPmStart + (clampedTarget - textCursor);
        resolved = true;
        return;
      }
      textCursor += len;
    } else {
      const len = inlineNodeLinearText(child).length;
      if (clampedTarget <= textCursor) {
        resultPos = childPmStart;
        resolved = true;
        return;
      }
      if (clampedTarget <= textCursor + len) {
        resultPos = childPmStart + child.nodeSize;
        resolved = true;
        return;
      }
      textCursor += len;
    }
  });

  if (!resolved) {
    resultPos = block.pos + 1 + block.node.content.size;
  }
  return resultPos;
}

function blockTextOffsetFromPmPos(block: PmBlockLookup, pmPos: number): number {
  const contentStart = block.pos + 1;
  if (pmPos <= contentStart) return 0;
  let textCursor = 0;
  let resolved = false;

  block.node.forEach((child, offsetInContent) => {
    if (resolved) return;
    const childPmStart = contentStart + offsetInContent;
    const childPmEnd = childPmStart + child.nodeSize;
    if (!child.isInline) return;

    if (child.isText) {
      const textLen = (child.text ?? "").length;
      if (pmPos <= childPmEnd) {
        textCursor += Math.max(0, Math.min(textLen, pmPos - childPmStart));
        resolved = true;
        return;
      }
      textCursor += textLen;
    } else {
      const textLen = inlineNodeLinearText(child).length;
      if (pmPos <= childPmStart) {
        resolved = true;
        return;
      }
      if (pmPos <= childPmEnd) {
        textCursor += textLen;
        resolved = true;
        return;
      }
      textCursor += textLen;
    }
  });

  return textCursor;
}

function closestBlockElement(
  node: Node | null,
  boundary: HTMLElement,
): HTMLElement | null {
  let curr: Node | null = node;
  while (curr && curr !== boundary) {
    if (curr instanceof HTMLElement && curr.dataset.blockId) {
      return curr;
    }
    curr = curr.parentNode;
  }
  return null;
}

interface DomTextSlice {
  node: Text;
  startOffset: number;
  endOffset: number;
}

function collectBlockTextSlices(blockEl: HTMLElement): {
  slices: DomTextSlice[];
  totalLength: number;
} {
  const slices: DomTextSlice[] = [];
  let cursor = 0;

  const walk = (el: Node) => {
    for (const child of Array.from(el.childNodes)) {
      if (child instanceof HTMLElement) {
        // Do not descend into nested blocks that carry their own data-block-id.
        if (child !== blockEl && child.dataset.blockId) continue;
        if (child.tagName === "BR") {
          cursor += 1;
          continue;
        }
        if (child.classList.contains("kdoc-math-inline")) {
          const latex = child.dataset.latex ?? "";
          cursor += latex.length + 2;
          continue;
        }
        if (child.classList.contains("kdoc-mention")) {
          cursor += 1;
          continue;
        }
        walk(child);
      } else if (child.nodeType === Node.TEXT_NODE) {
        const textNode = child as Text;
        const len = textNode.nodeValue?.length ?? 0;
        if (len > 0) {
          slices.push({
            node: textNode,
            startOffset: cursor,
            endOffset: cursor + len,
          });
          cursor += len;
        }
      }
    }
  };

  walk(blockEl);
  return { slices, totalLength: cursor };
}

function measureDomOffsetInBlock(
  blockEl: HTMLElement,
  targetNode: Node,
  targetOffset: number,
): number {
  const { slices, totalLength } = collectBlockTextSlices(blockEl);
  if (targetNode.nodeType === Node.TEXT_NODE) {
    const match = slices.find((s) => s.node === targetNode);
    if (match) {
      return (
        match.startOffset +
        Math.max(0, Math.min(targetOffset, match.endOffset - match.startOffset))
      );
    }
  }
  // Element boundary fallback: use DOM Range string length before targetNode.
  const range = blockEl.ownerDocument.createRange();
  range.setStart(blockEl, 0);
  try {
    range.setEnd(targetNode, targetOffset);
    return Math.min(totalLength, range.toString().length);
  } catch {
    return 0;
  }
}

/**
 * Extracts a `text_range` anchor from a native browser selection inside the
 * review full-text HTML container by mapping block DOM positions onto `pmDoc`.
 */
export function extractReviewAnchorFromDomSelection(
  pmDoc: ProseMirrorNode | null,
  containerEl: HTMLElement | null,
  selection: Selection | null,
): ExtractAnnotationAnchorResult | null {
  if (!pmDoc || !containerEl || !selection) return null;
  if (selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (
    !containerEl.contains(range.startContainer) ||
    !containerEl.contains(range.endContainer)
  ) {
    return null;
  }

  const startBlockEl = closestBlockElement(range.startContainer, containerEl);
  const endBlockEl = closestBlockElement(range.endContainer, containerEl);
  const startBlockId = startBlockEl?.dataset.blockId;
  const endBlockId = endBlockEl?.dataset.blockId;
  if (!startBlockEl || !endBlockEl || !startBlockId || !endBlockId) {
    return null;
  }

  const pmStartBlock = findPmBlockById(pmDoc, startBlockId);
  const pmEndBlock = findPmBlockById(pmDoc, endBlockId);
  if (!pmStartBlock || !pmEndBlock) return null;

  const startOffset = measureDomOffsetInBlock(
    startBlockEl,
    range.startContainer,
    range.startOffset,
  );
  const endOffset = measureDomOffsetInBlock(
    endBlockEl,
    range.endContainer,
    range.endOffset,
  );

  const fromPmPos = pmPosFromBlockTextOffset(pmStartBlock, startOffset);
  const toPmPos = pmPosFromBlockTextOffset(pmEndBlock, endOffset);
  if (toPmPos <= fromPmPos) return null;

  try {
    const pmSelection = TextSelection.create(pmDoc, fromPmPos, toPmPos);
    return extractAnnotationAnchorFromSelection(pmDoc, pmSelection);
  } catch {
    return null;
  }
}

/**
 * Removes previously injected annotation highlight wrappers and classes from
 * `containerEl` without recreating the rendered HTML tree.
 */
export function clearReviewHighlightsFromDom(containerEl: HTMLElement): void {
  const marks = containerEl.querySelectorAll<HTMLElement>(
    "mark[data-review-annotation-mark='true']",
  );
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
    parent.normalize();
  }

  const blocks = containerEl.querySelectorAll<HTMLElement>(
    "[data-block-id].kdoc-annotation-block",
  );
  for (const el of blocks) {
    el.classList.remove(
      "kdoc-annotation-block",
      "kdoc-annotation-active",
      "kdoc-annotation-resolved",
      "kdoc-annotation-overlap",
      "kdoc-annotation-pulse",
    );
    delete el.dataset.annotationThreadIds;
  }
}

interface TextHighlightSpan {
  start: number;
  end: number;
  threadId: string;
  isActive: boolean;
  isResolved: boolean;
  isPulse: boolean;
}

/**
 * Applies pure-DOM annotation highlights onto the read-only review full-text
 * container based on the resolved ProseMirror anchors.
 */
export function applyReviewHighlightsToDom(
  containerEl: HTMLElement | null,
  pmDoc: ProseMirrorNode | null,
  resolved: readonly ResolvedAnnotationAnchor<DocumentAnnotationThread>[],
  options: {
    activeThreadId: string | null;
    focusedResolvedThreadId: string | null;
    pulseThreadId: string | null;
  },
): void {
  if (!containerEl) return;
  clearReviewHighlightsFromDom(containerEl);
  if (!pmDoc || resolved.length === 0) return;

  const blockThreads = new Map<string, string[]>();
  const blockTextSpans = new Map<string, TextHighlightSpan[]>();

  for (const item of resolved) {
    if (item.resolvedState !== "anchored" || item.ranges.length === 0) {
      continue;
    }
    const isActive = item.threadId === options.activeThreadId;
    const isFocusedResolved = item.threadId === options.focusedResolvedThreadId;
    const isPulse = item.threadId === options.pulseThreadId;
    const isVisible =
      item.status === "open" || isActive || isFocusedResolved || isPulse;
    if (!isVisible) continue;

    for (const r of item.ranges) {
      if (r.kind === "block") {
        const list = blockThreads.get(r.blockId) ?? [];
        list.push(item.threadId);
        blockThreads.set(r.blockId, list);
      } else {
        const pmBlock = findPmBlockById(pmDoc, r.blockId);
        if (!pmBlock) continue;
        const start = blockTextOffsetFromPmPos(pmBlock, r.from);
        const end = blockTextOffsetFromPmPos(pmBlock, r.to);
        if (end <= start) continue;
        const list = blockTextSpans.get(r.blockId) ?? [];
        list.push({
          start,
          end,
          threadId: item.threadId,
          isActive,
          isResolved: item.status === "resolved",
          isPulse,
        });
        blockTextSpans.set(r.blockId, list);
      }
    }
  }

  for (const [blockId, threadIds] of blockThreads.entries()) {
    const blockEl = containerEl.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(blockId)}"]`,
    );
    if (!blockEl) continue;
    blockEl.classList.add("kdoc-annotation-block");
    if (threadIds.length > 1) {
      blockEl.classList.add("kdoc-annotation-overlap");
    }
    if (options.activeThreadId && threadIds.includes(options.activeThreadId)) {
      blockEl.classList.add("kdoc-annotation-active");
    }
    if (options.pulseThreadId && threadIds.includes(options.pulseThreadId)) {
      blockEl.classList.add("kdoc-annotation-pulse");
    }
    const allResolved = threadIds.every(
      (id) => resolved.find((r) => r.threadId === id)?.status === "resolved",
    );
    if (allResolved) {
      blockEl.classList.add("kdoc-annotation-resolved");
    }
    blockEl.dataset.annotationThreadIds = threadIds.join(",");
  }

  for (const [blockId, spans] of blockTextSpans.entries()) {
    const blockEl = containerEl.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(blockId)}"]`,
    );
    if (!blockEl) continue;

    // Partition block text into elementary non-overlapping intervals.
    const boundaries = new Set<number>();
    for (const s of spans) {
      boundaries.add(s.start);
      boundaries.add(s.end);
    }
    const points = [...boundaries].sort((a, b) => a - b);
    const segments: Array<{
      start: number;
      end: number;
      covering: TextHighlightSpan[];
    }> = [];
    for (let i = 0; i < points.length - 1; i += 1) {
      const segStart = points[i];
      const segEnd = points[i + 1];
      if (segEnd <= segStart) continue;
      const covering = spans.filter(
        (s) => s.start <= segStart && s.end >= segEnd,
      );
      if (covering.length > 0) {
        segments.push({ start: segStart, end: segEnd, covering });
      }
    }
    if (segments.length === 0) continue;

    const { slices } = collectBlockTextSlices(blockEl);
    // Apply from right to left so earlier text node references remain valid.
    for (let sIdx = slices.length - 1; sIdx >= 0; sIdx -= 1) {
      const slice = slices[sIdx];
      const matchingSegs = segments.filter(
        (seg) => seg.start < slice.endOffset && seg.end > slice.startOffset,
      );
      if (matchingSegs.length === 0) continue;

      for (let mIdx = matchingSegs.length - 1; mIdx >= 0; mIdx -= 1) {
        const seg = matchingSegs[mIdx];
        const localStart = Math.max(0, seg.start - slice.startOffset);
        const localEnd = Math.min(
          slice.endOffset - slice.startOffset,
          seg.end - slice.startOffset,
        );
        if (localEnd <= localStart) continue;

        let targetNode = slice.node;
        if (localEnd < (targetNode.nodeValue?.length ?? 0)) {
          targetNode.splitText(localEnd);
        }
        if (localStart > 0) {
          targetNode = targetNode.splitText(localStart);
        }

        const mark = containerEl.ownerDocument.createElement("mark");
        mark.dataset.reviewAnnotationMark = "true";
        mark.dataset.annotationThreadIds = seg.covering
          .map((c) => c.threadId)
          .join(",");
        mark.className = "kdoc-annotation-range";
        if (seg.covering.length > 1) {
          mark.classList.add("kdoc-annotation-overlap");
        }
        if (seg.covering.some((c) => c.isActive)) {
          mark.classList.add("kdoc-annotation-active");
        }
        if (seg.covering.every((c) => c.isResolved)) {
          mark.classList.add("kdoc-annotation-resolved");
        }
        if (seg.covering.some((c) => c.isPulse)) {
          mark.classList.add("kdoc-annotation-pulse");
        }
        targetNode.parentNode?.insertBefore(mark, targetNode);
        mark.appendChild(targetNode);
      }
    }
  }
}

export function hitTestReviewAnnotationElement(
  target: EventTarget | null,
  containerEl: HTMLElement | null,
  resolved: readonly ResolvedAnnotationAnchor<DocumentAnnotationThread>[],
): AnnotationClickHit[] {
  if (!(target instanceof HTMLElement) || !containerEl) return [];
  const hitEl = target.closest<HTMLElement>("[data-annotation-thread-ids]");
  if (!hitEl || !containerEl.contains(hitEl)) return [];
  const ids = (hitEl.dataset.annotationThreadIds ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (ids.length === 0) return [];

  const byId = new Map(resolved.map((r) => [r.threadId, r]));
  const hits: AnnotationClickHit[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    if (!item) continue;
    hits.push({
      threadId: item.threadId,
      status: item.status,
      anchor: item.anchor,
      resolvedState: item.resolvedState,
      ranges: item.ranges,
      documentOrder: item.documentOrder,
    });
  }
  return hits;
}

export function scrollToReviewAnnotationInDom(
  containerEl: HTMLElement | null,
  threadId: string,
): boolean {
  if (!containerEl) return false;
  const candidates = containerEl.querySelectorAll<HTMLElement>(
    "[data-annotation-thread-ids]",
  );
  for (const el of candidates) {
    const ids = (el.dataset.annotationThreadIds ?? "")
      .split(",")
      .map((s) => s.trim());
    if (ids.includes(threadId)) {
      if (typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
      }
      return true;
    }
  }
  return false;
}
