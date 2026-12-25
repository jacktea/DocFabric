import { MAX_INCLUDE_DEPTH, type KdocRenderContext } from "./context.ts";
import type { KDocNode } from "./types.ts";

const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function toLowerAlpha(value: number): string {
  let n = value;
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out || "a";
}

function toLowerRoman(value: number): string {
  if (value > 3999) return String(value);
  let remaining = value;
  let out = "";
  for (const [unit, numeral] of ROMAN_NUMERALS) {
    while (remaining >= unit) {
      out += numeral;
      remaining -= unit;
    }
  }
  return out || "i";
}

/**
 * Format an ordered list item marker using the 3-layer cycle:
 * depth % 3 === 0 -> decimal (`1.`)
 * depth % 3 === 1 -> lower-alpha (`a.`, `aa.`)
 * depth % 3 === 2 -> lower-roman (`i.`, `iv.`)
 */
export function formatOrderedMarker(value: number, depth: number): string {
  const normalizedValue = Number.isFinite(value)
    ? Math.max(1, Math.trunc(value))
    : 1;
  const normalizedDepth = Number.isFinite(depth) ? Math.trunc(depth) : 0;
  const cycle = ((normalizedDepth % 3) + 3) % 3;
  if (cycle === 1) return `${toLowerAlpha(normalizedValue)}.`;
  if (cycle === 2) return `${toLowerRoman(normalizedValue)}.`;
  return `${normalizedValue}.`;
}

/** Normalize a heading level into 1..6 (defaulting to 2, matching KDoc renderer). */
export function normalizeHeadingLevel(raw: unknown): number {
  const num = typeof raw === "number" ? Math.trunc(raw) : Number(raw);
  if (!Number.isFinite(num) || num < 1 || num > 6) return 2;
  return num;
}

/**
 * Advance the mutable 6-level heading counters in place for one numbered heading
 * and return its formatted dot-separated label (e.g. "1", "1.1", "1.1.1").
 */
export function advanceHeadingCounters(
  counters: number[],
  level: number,
  numberingStart?: unknown,
): string {
  const normalizedLevel = normalizeHeadingLevel(level);
  const idx = normalizedLevel - 1;
  while (counters.length < 6) counters.push(0);
  if (
    typeof numberingStart === "number" &&
    Number.isSafeInteger(numberingStart) &&
    numberingStart >= 1
  ) {
    counters[idx] = numberingStart;
  } else {
    counters[idx] += 1;
  }
  for (let i = idx + 1; i < 6; i += 1) {
    counters[i] = 0;
  }
  const parts: string[] = [];
  for (let i = 0; i <= idx; i += 1) {
    parts.push(String(counters[i] > 0 ? counters[i] : 1));
  }
  return parts.join(".");
}

export interface ComputeHeadingNumbersOptions {
  /** Base heading level offset applied to headings in this tree (default 0). */
  headingOffset?: number;
  /** Whether resolved documentInclude bodies join this counter sequence (default true). */
  includeEmbeddedHeadings?: boolean;
  /** Resolver for documentInclude nodes (optional). */
  resolveInclude?: KdocRenderContext["resolveInclude"];
  /** Maximum documentInclude recursion depth (default MAX_INCLUDE_DEPTH = 16). */
  maxIncludeDepth?: number;
}

export interface IncludeGuardState {
  includeDepth: number;
  headingOffset: number;
  headingScope: string;
  ancestorRefs: ReadonlySet<string>;
  ancestorDocs: ReadonlySet<string>;
  ancestorWholeDocs: ReadonlySet<string>;
}

export function createInitialIncludeGuard(
  headingOffset = 0,
): IncludeGuardState {
  return {
    includeDepth: 0,
    headingOffset: normalizeHeadingOffset(headingOffset),
    headingScope: "",
    ancestorRefs: new Set(),
    ancestorDocs: new Set(),
    ancestorWholeDocs: new Set(),
  };
}

export function normalizeHeadingOffset(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(5, Math.trunc(raw)));
}

export function readIncludeTarget(attrs: Record<string, unknown>): {
  documentId: string;
  blockId?: string;
  revision?: number;
  headingOffset: number;
  refKey: string;
} | null {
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
  const headingOffset = normalizeHeadingOffset(attrs.headingOffset);
  const refKey = `${documentId}@${revision ?? "live"}#${blockId ?? "*"}`;
  return { documentId, blockId, revision, headingOffset, refKey };
}

export function checkIncludeCycleOrDepth(
  target: { documentId: string; blockId?: string; refKey: string },
  guard: IncludeGuardState,
  maxIncludeDepth: number,
): "cycle" | "max_depth" | null {
  if (guard.includeDepth + 1 > maxIncludeDepth) {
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

export function advanceIncludeGuard(
  guard: IncludeGuardState,
  target: {
    documentId: string;
    blockId?: string;
    refKey: string;
    headingOffset: number;
  },
  scopeToken: string,
): IncludeGuardState {
  const nextRefs = new Set(guard.ancestorRefs);
  nextRefs.add(target.refKey);
  const nextDocs = new Set(guard.ancestorDocs);
  nextDocs.add(target.documentId);
  const nextWholeDocs = new Set(guard.ancestorWholeDocs);
  if (!target.blockId) nextWholeDocs.add(target.documentId);
  const nextScope = guard.headingScope
    ? `${guard.headingScope}/${scopeToken}`
    : scopeToken;
  return {
    includeDepth: guard.includeDepth + 1,
    headingOffset: guard.headingOffset + target.headingOffset,
    headingScope: nextScope,
    ancestorRefs: nextRefs,
    ancestorDocs: nextDocs,
    ancestorWholeDocs: nextWholeDocs,
  };
}

export function headingNumberLookupKey(
  node: KDocNode,
  headingScope: string,
): string | KDocNode {
  if (!headingScope) {
    return typeof node.id === "string" && node.id.length > 0 ? node.id : node;
  }
  if (typeof node.id === "string" && node.id.length > 0) {
    return `${headingScope}::${node.id}`;
  }
  return node;
}

/**
 * Compute multi-level heading numbers (`"1"`, `"1.1"`, `"1.1.1"`) across a KDoc
 * block tree according to ADR-067 §D3. Only headings with `attrs.numbering === true`
 * participate in counting and appear in the returned map (keyed by `node.id`
 * when present, or the node object reference otherwise).
 */
export function computeHeadingNumbers(
  nodes: readonly KDocNode[] | undefined,
  options?: ComputeHeadingNumbersOptions,
): Map<string | KDocNode, string> {
  const numbers = new Map<string | KDocNode, string>();
  const counters = [0, 0, 0, 0, 0, 0];
  const includeEmbeddedHeadings = options?.includeEmbeddedHeadings !== false;
  const maxIncludeDepth = options?.maxIncludeDepth ?? MAX_INCLUDE_DEPTH;

  const walk = (
    list: readonly KDocNode[] | undefined,
    guard: IncludeGuardState,
    resolveInclude: KdocRenderContext["resolveInclude"],
  ): void => {
    if (!list) return;
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (node.type === "codeBlock") continue;
      if (node.type === "heading") {
        if (node.attrs?.numbering === true) {
          const effectiveLevel = Math.min(
            6,
            Math.max(
              1,
              normalizeHeadingLevel(node.attrs?.level) + guard.headingOffset,
            ),
          );
          const label = advanceHeadingCounters(
            counters,
            effectiveLevel,
            node.attrs?.numberingStart,
          );
          const key = headingNumberLookupKey(node, guard.headingScope);
          numbers.set(key, label);
        }
        continue;
      }
      if (node.type === "documentInclude") {
        if (!includeEmbeddedHeadings || !resolveInclude) continue;
        const attrs = (node.attrs ?? {}) as Record<string, unknown>;
        const target = readIncludeTarget(attrs);
        if (!target) continue;
        if (checkIncludeCycleOrDepth(target, guard, maxIncludeDepth)) continue;
        const resolved = resolveInclude(node.id ?? "", attrs);
        if (
          !resolved ||
          resolved.unavailableReason ||
          !Array.isArray(resolved.content)
        ) {
          continue;
        }
        const scopeToken = node.id ? node.id : `inc-${i}`;
        const childGuard = advanceIncludeGuard(guard, target, scopeToken);
        const childResolver =
          resolved.context?.resolveInclude ?? resolveInclude;
        walk(resolved.content, childGuard, childResolver);
        continue;
      }
      if (Array.isArray(node.content) && node.content.length > 0) {
        walk(node.content, guard, resolveInclude);
      }
    }
  };

  walk(
    nodes,
    createInitialIncludeGuard(options?.headingOffset ?? 0),
    options?.resolveInclude,
  );
  return numbers;
}
