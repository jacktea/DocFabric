// 任意两版 KDoc / Tiptap JSON 的结构差异。按稳定块 ID 对齐；没有 id 的
// 节点退化为位置键。接口不绑定具体 Revision，宿主可比较草稿、批准修订或
// 任意历史版本。
import type { JSONContent } from "@tiptap/core";

export type KdocChangeKind = "added" | "removed" | "changed" | "moved";

export interface KdocBlockChange {
  id: string;
  kind: KdocChangeKind;
  left?: JSONContent;
  right?: JSONContent;
}

export interface DiffLine {
  kind: "same" | "local" | "server";
  text: string;
}

export interface InlineDiffSpan {
  kind: "same" | "removed" | "added";
  text: string;
}

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, inner) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : inner,
  );

const blockKey = (node: JSONContent, index: number): string => {
  const id = node.attrs?.id;
  return typeof id === "string" && id ? id : `#${index}:${node.type ?? "?"}`;
};

export function diffKdocBlocks(
  left: readonly JSONContent[],
  right: readonly JSONContent[],
): KdocBlockChange[] {
  const leftKeys = left.map(blockKey);
  const rightKeys = right.map(blockKey);
  const rightIndex = new Map(rightKeys.map((key, index) => [key, index]));
  const leftIndex = new Map(leftKeys.map((key, index) => [key, index]));

  const commonLeft = leftKeys.filter((key) => rightIndex.has(key));
  const commonRight = rightKeys.filter((key) => leftIndex.has(key));
  const rankLeft = new Map(commonLeft.map((key, index) => [key, index]));
  const rankRight = new Map(commonRight.map((key, index) => [key, index]));

  const changes: KdocBlockChange[] = [];
  leftKeys.forEach((key, index) => {
    const target = rightIndex.get(key);
    if (target === undefined) {
      changes.push({ id: key, kind: "removed", left: left[index] });
      return;
    }
    const before = left[index];
    const after = right[target];
    if (stable(before) !== stable(after)) {
      changes.push({ id: key, kind: "changed", left: before, right: after });
    } else if (rankLeft.get(key) !== rankRight.get(key)) {
      changes.push({ id: key, kind: "moved", left: before, right: after });
    }
  });
  rightKeys.forEach((key, index) => {
    if (!leftIndex.has(key)) {
      changes.push({ id: key, kind: "added", right: right[index] });
    }
  });
  return changes;
}

/** 供 UI 展示的纯文本摘要；保留块结构的主要文字，忽略格式细节。 */
export function kdocBlockText(node: JSONContent | undefined): string {
  if (!node) return "";
  if (typeof node.type === "string" && node.type === "image") return "［图片］";
  if (typeof node.text === "string") return node.text;
  const inner = (node.content ?? []).map(kdocBlockText).join("");
  if (!inner) {
    const attrs = node.attrs ?? {};
    const hint =
      typeof attrs.assetId === "string"
        ? attrs.assetId
        : typeof attrs.snippetId === "string"
          ? attrs.snippetId
          : typeof attrs.documentId === "string"
            ? attrs.documentId
            : typeof node.type === "string"
              ? node.type
              : "";
    return hint ? `［${hint}］` : "";
  }
  return inner;
}

/**
 * 行级差异（LCS）。超过 400×400 行时返回 null，由调用方提示使用完整双栏。
 */
export function lineDiff(left: string, right: string): DiffLine[] | null {
  const a = left.split("\n");
  const b = right.split("\n");
  if (a.length * b.length > 160000) return null;
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        a[i] === b[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      out.push({ kind: "server", text: a[i] });
      i += 1;
    } else {
      out.push({ kind: "local", text: b[j] });
      j += 1;
    }
  }
  while (i < a.length) {
    out.push({ kind: "server", text: a[i] });
    i += 1;
  }
  while (j < b.length) {
    out.push({ kind: "local", text: b[j] });
    j += 1;
  }
  return out;
}

/**
 * 将中英文混合文本切分为词/字级别 token，便于行内/字词级差异对比。
 * - ASCII 连续词/数字保留为整词；
 * - CJK 字符逐字切分；
 * - 空白与标点单独成段，保证拼接后逐字符无损还原原文。
 */
export function tokenizeForDiff(text: string): string[] {
  if (!text) return [];
  return text.match(/[A-Za-z0-9_.-]+|[\r\n]+|[ \t]+|[\s\S]/g) ?? [];
}

/**
 * 计算两段文本的字词级 LCS 差异并合并相邻同类型片段。
 * 当 token 乘积超过 250,000 时返回 null，由调用方退回行级或双卡展示。
 */
export function inlineTextDiff(
  before: string,
  after: string,
): InlineDiffSpan[] | null {
  const a = tokenizeForDiff(before);
  const b = tokenizeForDiff(after);
  if (a.length * b.length > 250000) return null;

  const cols = b.length + 1;
  const table = new Int32Array((a.length + 1) * cols);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[rowOffset + j] =
        a[i] === b[j]
          ? table[nextRowOffset + j + 1] + 1
          : Math.max(table[nextRowOffset + j], table[rowOffset + j + 1]);
    }
  }

  const out: InlineDiffSpan[] = [];
  const pushSpan = (kind: InlineDiffSpan["kind"], text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) {
      last.text += text;
    } else {
      out.push({ kind, text });
    }
  };

  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pushSpan("same", a[i]);
      i += 1;
      j += 1;
    } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) {
      pushSpan("removed", a[i]);
      i += 1;
    } else {
      pushSpan("added", b[j]);
      j += 1;
    }
  }
  while (i < a.length) {
    pushSpan("removed", a[i]);
    i += 1;
  }
  while (j < b.length) {
    pushSpan("added", b[j]);
    j += 1;
  }
  return out;
}
