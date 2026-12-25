import {
  MAX_INCLUDE_DEPTH,
  advanceHeadingCounters,
  normalizeHeadingLevel,
  type KDocNode,
} from "@docfabric/kdoc-renderer";
import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  advanceIncludeRecursionGuard,
  applyHeadingOffset,
  checkIncludeGuardViolation,
  createIncludeRecursionGuard,
  extractKdocHeadingPlainText,
  readDocumentIncludeTarget,
  type DocumentIncludeCacheEntry,
  type IncludeRecursionGuard,
} from "./documentIncludeState.ts";
import { computeHeadingNumbersFromPmDoc } from "./headingNumbering.ts";

export interface DocumentTocOptions {
  /** Whether headings from resolved documentInclude blocks join the TOC (default true). */
  includeEmbeddedHeadings?: boolean;
  /** Optional map of resolved documentInclude cache entries keyed by target refKey. */
  resolvedIncludes?: ReadonlyMap<string, DocumentIncludeCacheEntry>;
  /** Maximum documentInclude recursion depth (default MAX_INCLUDE_DEPTH = 16). */
  maxIncludeDepth?: number;
}

export interface DocumentTocItem {
  /** React key and navigation identifier; falls back when `blockId` is absent. */
  id: string;
  /** Exact `attrs.id` on the heading block when present. */
  blockId: string | null;
  /** ProseMirror node start position when extracted from a live editor doc. */
  pos: number | null;
  /** Heading level 1..6. */
  level: number;
  /** Plain normalized display text of the heading. */
  text: string;
  /** 0-based visual indentation depth relative to the shallowest heading. */
  depth: number;
  /** Computed multi-level number when `attrs.numbering === true`. */
  number?: string;
}

interface RawTocItem {
  blockId: string | null;
  pos: number | null;
  level: number;
  text: string;
  number?: string;
}

function normalizeLevel(raw: unknown): number {
  const num = typeof raw === "number" ? Math.trunc(raw) : Number(raw);
  if (!Number.isFinite(num) || num < 1 || num > 6) return 2;
  return num;
}

function normalizeText(parts: readonly string[]): string {
  return parts.join("").replace(/\s+/g, " ").trim();
}

/** Extract normalized plain text from a ProseMirror heading node. */
export function extractHeadingTextFromNode(node: ProseMirrorNode): string {
  const parts: string[] = [];
  node.descendants((child) => {
    if (child.isText) {
      parts.push(child.text ?? "");
    } else if (child.type.name === "hardBreak") {
      parts.push(" ");
    } else if (child.type.name === "mention") {
      parts.push(`@${String(child.attrs?.userId ?? "")}`);
    } else if (child.type.name === "inlineMath") {
      const latex =
        typeof child.attrs?.latex === "string" ? child.attrs.latex : "";
      if (latex) parts.push(`$${latex}$`);
    }
    return true;
  });
  return normalizeText(parts);
}

/** Extract normalized plain text from a KDoc/Tiptap heading JSON node. */
export function extractHeadingTextFromJson(node: JSONContent): string {
  const parts: string[] = [];
  const walk = (nodes: readonly JSONContent[] | undefined) => {
    if (!nodes) return;
    for (const child of nodes) {
      if (child.type === "text") {
        parts.push(child.text ?? "");
      } else if (child.type === "hardBreak") {
        parts.push(" ");
      } else if (child.type === "mention") {
        parts.push(`@${String(child.attrs?.userId ?? "")}`);
      } else if (child.type === "inlineMath") {
        const latex =
          typeof child.attrs?.latex === "string" ? child.attrs.latex : "";
        if (latex) parts.push(`$${latex}$`);
      } else if (Array.isArray(child.content)) {
        walk(child.content);
      }
    }
  };
  walk(node.content);
  return normalizeText(parts);
}

function buildTocItems(rawItems: readonly RawTocItem[]): DocumentTocItem[] {
  if (rawItems.length === 0) return [];
  const minLevel = Math.min(...rawItems.map((item) => item.level));
  const seen = new Map<string, number>();
  return rawItems.map((item, index) => {
    const base =
      item.blockId ??
      (item.pos !== null ? `heading-${item.pos}` : `heading-${index}`);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    const id = count === 0 ? base : `${base}#${count}`;
    return {
      id,
      blockId: item.blockId,
      pos: item.pos,
      level: item.level,
      text: item.text,
      depth: item.level - minLevel,
      ...(item.number ? { number: item.number } : {}),
    };
  });
}

function collectEmbeddedTocHeadings(
  nodes: readonly KDocNode[],
  anchorPos: number | null,
  scopePrefix: string,
  counters: number[],
  guard: IncludeRecursionGuard,
  resolvedIncludes: ReadonlyMap<string, DocumentIncludeCacheEntry>,
  maxIncludeDepth: number,
  out: RawTocItem[],
) {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node.type === "codeBlock") continue;
    if (node.type === "heading") {
      const level = applyHeadingOffset(node.attrs?.level, guard.headingOffset);
      const num =
        node.attrs?.numbering === true
          ? advanceHeadingCounters(counters, level, node.attrs?.numberingStart)
          : undefined;
      const text = extractKdocHeadingPlainText(node);
      if (text.length > 0) {
        const rawId = typeof node.id === "string" && node.id ? node.id : null;
        out.push({
          blockId: rawId
            ? `${scopePrefix}::${rawId}`
            : `${scopePrefix}::h-${i}`,
          pos: anchorPos,
          level,
          text,
          ...(num ? { number: num } : {}),
        });
      }
      continue;
    }
    if (node.type === "documentInclude") {
      const target = readDocumentIncludeTarget(
        (node.attrs ?? {}) as Record<string, unknown>,
      );
      if (!target) continue;
      if (checkIncludeGuardViolation(target, guard, maxIncludeDepth)) continue;
      const entry = resolvedIncludes.get(target.refKey);
      if (!entry || entry.unavailableReason || !Array.isArray(entry.content)) {
        continue;
      }
      const nextScope = `${scopePrefix}/${node.id || `inc-${i}`}`;
      collectEmbeddedTocHeadings(
        entry.content,
        anchorPos,
        nextScope,
        counters,
        advanceIncludeRecursionGuard(guard, target),
        resolvedIncludes,
        maxIncludeDepth,
        out,
      );
      continue;
    }
    if (Array.isArray(node.content) && node.content.length > 0) {
      collectEmbeddedTocHeadings(
        node.content,
        anchorPos,
        scopePrefix,
        counters,
        guard,
        resolvedIncludes,
        maxIncludeDepth,
        out,
      );
    }
  }
}

/** Extract heading-type blocks from a live ProseMirror document in order. */
export function extractDocumentToc(
  doc: ProseMirrorNode,
  options?: DocumentTocOptions,
): DocumentTocItem[] {
  const includeEmbeddedHeadings = options?.includeEmbeddedHeadings !== false;
  const resolvedIncludes = options?.resolvedIncludes;
  const maxIncludeDepth = options?.maxIncludeDepth ?? MAX_INCLUDE_DEPTH;
  const headingNumbers = computeHeadingNumbersFromPmDoc(doc, options);
  const counters = [0, 0, 0, 0, 0, 0];
  const raw: RawTocItem[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") return false;
    if (node.type.name === "heading") {
      const level = normalizeHeadingLevel(node.attrs?.level);
      const liveNum =
        node.attrs?.numbering === true
          ? advanceHeadingCounters(counters, level, node.attrs?.numberingStart)
          : undefined;
      const text = extractHeadingTextFromNode(node);
      if (text.length > 0) {
        const rawId = node.attrs?.id;
        const num = headingNumbers.get(pos)?.label ?? liveNum;
        raw.push({
          blockId: typeof rawId === "string" && rawId ? rawId : null,
          pos,
          level: normalizeLevel(node.attrs?.level),
          text,
          ...(num ? { number: num } : {}),
        });
      }
      return false;
    }
    if (
      node.type.name === "documentInclude" &&
      includeEmbeddedHeadings &&
      resolvedIncludes &&
      resolvedIncludes.size > 0
    ) {
      const target = readDocumentIncludeTarget(
        node.attrs as Record<string, unknown>,
      );
      if (target) {
        const guard = createIncludeRecursionGuard(0);
        if (!checkIncludeGuardViolation(target, guard, maxIncludeDepth)) {
          const entry = resolvedIncludes.get(target.refKey);
          if (
            entry &&
            !entry.unavailableReason &&
            Array.isArray(entry.content)
          ) {
            const scopePrefix =
              typeof node.attrs?.id === "string" && node.attrs.id
                ? node.attrs.id
                : `inc-${pos}`;
            collectEmbeddedTocHeadings(
              entry.content,
              pos,
              scopePrefix,
              counters,
              advanceIncludeRecursionGuard(guard, target),
              resolvedIncludes,
              maxIncludeDepth,
              raw,
            );
          }
        }
      }
      return false;
    }
    return true;
  });
  return buildTocItems(raw);
}

/** Extract heading-type blocks from a KDoc/Tiptap JSON document in order. */
export function extractDocumentTocFromJson(
  doc: JSONContent | null | undefined,
  options?: DocumentTocOptions,
): DocumentTocItem[] {
  if (!doc) return [];
  const includeEmbeddedHeadings = options?.includeEmbeddedHeadings !== false;
  const resolvedIncludes = options?.resolvedIncludes;
  const maxIncludeDepth = options?.maxIncludeDepth ?? MAX_INCLUDE_DEPTH;
  const raw: RawTocItem[] = [];
  const counters = [0, 0, 0, 0, 0, 0];
  const walk = (node: JSONContent) => {
    if (node.type === "codeBlock") return;
    if (node.type === "heading") {
      const level = normalizeHeadingLevel(node.attrs?.level);
      const num =
        node.attrs?.numbering === true
          ? advanceHeadingCounters(counters, level, node.attrs?.numberingStart)
          : undefined;
      const text = extractHeadingTextFromJson(node);
      if (text.length > 0) {
        const rawId = node.attrs?.id ?? (node as { id?: unknown }).id;
        raw.push({
          blockId: typeof rawId === "string" && rawId ? rawId : null,
          pos: null,
          level: normalizeLevel(node.attrs?.level),
          text,
          ...(num ? { number: num } : {}),
        });
      }
      return;
    }
    if (
      node.type === "documentInclude" &&
      includeEmbeddedHeadings &&
      resolvedIncludes &&
      resolvedIncludes.size > 0
    ) {
      const target = readDocumentIncludeTarget(
        (node.attrs ?? {}) as Record<string, unknown>,
      );
      if (target) {
        const guard = createIncludeRecursionGuard(0);
        if (!checkIncludeGuardViolation(target, guard, maxIncludeDepth)) {
          const entry = resolvedIncludes.get(target.refKey);
          if (
            entry &&
            !entry.unavailableReason &&
            Array.isArray(entry.content)
          ) {
            const rawId = node.attrs?.id ?? (node as { id?: unknown }).id;
            const scopePrefix =
              typeof rawId === "string" && rawId ? rawId : "inc";
            collectEmbeddedTocHeadings(
              entry.content,
              null,
              scopePrefix,
              counters,
              advanceIncludeRecursionGuard(guard, target),
              resolvedIncludes,
              maxIncludeDepth,
              raw,
            );
          }
        }
      }
      return;
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        walk(child);
      }
    }
  };
  walk(doc);
  return buildTocItems(raw);
}

/** Structural equality check to skip redundant TOC state updates. */
export function tocItemsEqual(
  a: readonly DocumentTocItem[],
  b: readonly DocumentTocItem[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      left.id !== right.id ||
      left.blockId !== right.blockId ||
      left.pos !== right.pos ||
      left.level !== right.level ||
      left.text !== right.text ||
      left.depth !== right.depth ||
      left.number !== right.number
    ) {
      return false;
    }
  }
  return true;
}

/** Minimum right-side outer gutter (px) needed to dock the expanded TOC outside `.editor-page`. */
export const TOC_OUTER_GUTTER_MIN_WIDTH = 244;

export interface TocFloatingLayout {
  top: number;
  right: number;
  maxHeight: number;
  maxWidth: number;
  wide: boolean;
  rightGutter: number;
  overlay: boolean;
}

/**
 * Compute floating TOC viewport coordinates and whether it must switch into
 * overlay mode (`rightGutter < 244px`) to avoid overlapping `.editor-page` content.
 */
export function computeTocFloatingLayout(input: {
  stageRect: {
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  clientWidth: number;
  isCanvas: boolean;
  pageRect: { right: number; width: number } | null;
  viewportWidth: number;
  viewportHeight: number;
}): TocFloatingLayout | null {
  const {
    stageRect,
    clientWidth,
    isCanvas,
    pageRect,
    viewportWidth,
    viewportHeight,
  } = input;
  if (stageRect.width <= 0 || stageRect.height <= 0) return null;
  const contentWidth = clientWidth || stageRect.width;
  const contentRight = isCanvas
    ? stageRect.left + contentWidth
    : stageRect.right;
  const top = Math.max(8, Math.round(stageRect.top + 14));
  const right = Math.max(8, Math.round(viewportWidth - contentRight + 14));
  const visibleBottom = Math.min(stageRect.bottom, viewportHeight);
  const maxHeight = Math.max(
    160,
    Math.min(440, Math.round(visibleBottom - top - 14)),
  );
  const maxWidth = Math.max(180, Math.min(236, Math.round(contentWidth - 24)));
  const wide = contentWidth >= 768;
  const rightGutter =
    pageRect && pageRect.width > 0
      ? Math.round(contentRight - pageRect.right)
      : 0;
  const overlay = rightGutter < TOC_OUTER_GUTTER_MIN_WIDTH;
  return { top, right, maxHeight, maxWidth, wide, rightGutter, overlay };
}

/** Determine the active TOC heading ID from viewport-relative heading tops. */
export function activeTocIdByScroll(
  entries: ReadonlyArray<{ id: string; top: number }>,
  viewportTop: number,
  offset = 84,
): string | null {
  if (entries.length === 0) return null;
  const threshold = viewportTop + offset;
  let active = entries[0].id;
  for (const entry of entries) {
    if (entry.top <= threshold) {
      active = entry.id;
    }
  }
  return active;
}
