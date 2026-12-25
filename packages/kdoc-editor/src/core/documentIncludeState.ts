// Shared documentInclude resolution cache, cycle/depth guards and heading
// traversal helpers for ProseMirror NodeView, headingNumbering and TOC.

import {
  MAX_INCLUDE_DEPTH,
  normalizeHeadingLevel,
  type KDocNode,
} from "@docfabric/kdoc-renderer";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";

export const DOCUMENT_INCLUDE_UPDATE_META = "kdocDocumentIncludeUpdate";
export const HEADING_NUMBERING_REFRESH_META = "kdocHeadingNumberingRefresh";

export interface DocumentIncludeTarget {
  documentId: string;
  blockId?: string;
  revision?: number;
  headingOffset: number;
  refKey: string;
}

export interface DocumentIncludeCacheEntry {
  key: string;
  documentId: string;
  blockId?: string;
  revision?: number;
  title?: string;
  content: KDocNode[];
  resolvedRevision?: number;
  isLive: boolean;
  unavailableReason?: "missing" | "forbidden" | "cycle" | "max_depth" | "error";
}

export interface DocumentIncludeSyncState {
  version: number;
  entries: ReadonlyMap<string, DocumentIncludeCacheEntry>;
}

export interface DocumentIncludeUpdateMeta {
  entries: readonly DocumentIncludeCacheEntry[];
}

export const documentIncludeSyncKey = new PluginKey<DocumentIncludeSyncState>(
  "kdocDocumentIncludeSync",
);

export function normalizeIncludeHeadingOffset(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(5, Math.trunc(raw)));
}

export function documentIncludeTargetKey(target: {
  documentId: string;
  blockId?: string;
  revision?: number;
}): string {
  return `${target.documentId}@${target.revision ?? "live"}#${target.blockId ?? "*"}`;
}

export function readDocumentIncludeTarget(
  attrs: Record<string, unknown> | undefined | null,
): DocumentIncludeTarget | null {
  if (!attrs) return null;
  const documentId =
    typeof attrs.documentId === "string" ? attrs.documentId.trim() : "";
  if (!documentId) return null;
  const blockId =
    typeof attrs.blockId === "string" && attrs.blockId.trim()
      ? attrs.blockId.trim()
      : undefined;
  const revision =
    typeof attrs.revision === "number" &&
    Number.isSafeInteger(attrs.revision) &&
    attrs.revision >= 1
      ? attrs.revision
      : undefined;
  const headingOffset = normalizeIncludeHeadingOffset(attrs.headingOffset);
  const refKey = documentIncludeTargetKey({ documentId, blockId, revision });
  return { documentId, blockId, revision, headingOffset, refKey };
}

export interface IncludeRecursionGuard {
  depth: number;
  headingOffset: number;
  ancestorRefs: ReadonlySet<string>;
  ancestorDocs: ReadonlySet<string>;
  ancestorWholeDocs: ReadonlySet<string>;
}

export function createIncludeRecursionGuard(
  headingOffset = 0,
): IncludeRecursionGuard {
  return {
    depth: 0,
    headingOffset: normalizeIncludeHeadingOffset(headingOffset),
    ancestorRefs: new Set(),
    ancestorDocs: new Set(),
    ancestorWholeDocs: new Set(),
  };
}

export function checkIncludeGuardViolation(
  target: DocumentIncludeTarget,
  guard: IncludeRecursionGuard,
  maxIncludeDepth = MAX_INCLUDE_DEPTH,
): "cycle" | "max_depth" | null {
  if (guard.depth + 1 > maxIncludeDepth) {
    return "max_depth";
  }
  if (guard.ancestorRefs.has(target.refKey)) {
    return "cycle";
  }
  if (guard.ancestorWholeDocs.has(target.documentId)) {
    return "cycle";
  }
  if (!target.blockId && guard.ancestorDocs.has(target.documentId)) {
    return "cycle";
  }
  return null;
}

export function advanceIncludeRecursionGuard(
  guard: IncludeRecursionGuard,
  target: DocumentIncludeTarget,
): IncludeRecursionGuard {
  const nextRefs = new Set(guard.ancestorRefs);
  nextRefs.add(target.refKey);
  const nextDocs = new Set(guard.ancestorDocs);
  nextDocs.add(target.documentId);
  const nextWholeDocs = new Set(guard.ancestorWholeDocs);
  if (!target.blockId) nextWholeDocs.add(target.documentId);
  return {
    depth: guard.depth + 1,
    headingOffset: guard.headingOffset + target.headingOffset,
    ancestorRefs: nextRefs,
    ancestorDocs: nextDocs,
    ancestorWholeDocs: nextWholeDocs,
  };
}

export function extractKdocHeadingPlainText(node: KDocNode): string {
  const parts: string[] = [];
  const walk = (list: readonly KDocNode[] | undefined) => {
    if (!list) return;
    for (const child of list) {
      if (child.type === "text") {
        parts.push(typeof child.text === "string" ? child.text : "");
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
  return parts.join("").replace(/\s+/g, " ").trim();
}

export function applyHeadingOffset(rawLevel: unknown, offset: number): number {
  return Math.min(6, Math.max(1, normalizeHeadingLevel(rawLevel) + offset));
}

export function createDocumentIncludeSyncPlugin(): Plugin<DocumentIncludeSyncState> {
  return new Plugin<DocumentIncludeSyncState>({
    key: documentIncludeSyncKey,
    state: {
      init: () => ({
        version: 0,
        entries: new Map<string, DocumentIncludeCacheEntry>(),
      }),
      apply(tr, prev) {
        const meta = tr.getMeta(DOCUMENT_INCLUDE_UPDATE_META) as
          DocumentIncludeUpdateMeta | undefined;
        if (
          !meta ||
          !Array.isArray(meta.entries) ||
          meta.entries.length === 0
        ) {
          return prev;
        }
        let changed = false;
        const next = new Map(prev.entries);
        for (const entry of meta.entries) {
          const existing = next.get(entry.key);
          if (
            existing &&
            existing.title === entry.title &&
            existing.resolvedRevision === entry.resolvedRevision &&
            existing.isLive === entry.isLive &&
            existing.unavailableReason === entry.unavailableReason &&
            existing.content === entry.content
          ) {
            continue;
          }
          next.set(entry.key, entry);
          changed = true;
        }
        if (!changed) return prev;
        return {
          version: prev.version + 1,
          entries: next,
        };
      },
    },
  });
}

export function getDocumentIncludeVersion(state: EditorState): number {
  return documentIncludeSyncKey.getState(state)?.version ?? 0;
}

export function getDocumentIncludeResolvedMap(
  state: EditorState,
): ReadonlyMap<string, DocumentIncludeCacheEntry> {
  return (
    documentIncludeSyncKey.getState(state)?.entries ??
    new Map<string, DocumentIncludeCacheEntry>()
  );
}
