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

/**
 * Compute multi-level heading numbers (`"1"`, `"1.1"`, `"1.1.1"`) across a KDoc
 * block tree according to ADR-067 §D3. Only headings with `attrs.numbering === true`
 * participate in counting and appear in the returned map (keyed by `node.id`
 * when present, or the node object reference otherwise).
 */
export function computeHeadingNumbers(
  nodes: readonly KDocNode[] | undefined,
): Map<string | KDocNode, string> {
  const numbers = new Map<string | KDocNode, string>();
  const counters = [0, 0, 0, 0, 0, 0];

  const walk = (list: readonly KDocNode[] | undefined): void => {
    if (!list) return;
    for (const node of list) {
      if (node.type === "codeBlock") continue;
      if (node.type === "heading") {
        if (node.attrs?.numbering === true) {
          const label = advanceHeadingCounters(
            counters,
            normalizeHeadingLevel(node.attrs?.level),
            node.attrs?.numberingStart,
          );
          const key =
            typeof node.id === "string" && node.id.length > 0 ? node.id : node;
          numbers.set(key, label);
        }
        continue;
      }
      if (Array.isArray(node.content) && node.content.length > 0) {
        walk(node.content);
      }
    }
  };

  walk(nodes);
  return numbers;
}
