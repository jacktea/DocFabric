// 纯函数 KDoc 块级合并引擎（@docfabric/kdoc-diff/core，P2-T168）。
// 仅依赖 @docfabric/kdoc-tiptap 的权威 nodeSpecs 与 validateKdocDocument，
// 确保合并输出自动完成全局块 ID 去重、documentLink.occurrenceId 唯一性修复与 KDoc V1 强校验。

import {
  nodeSpecs,
  validateKdocDocument,
  type KDocDocument,
  type KDocMark,
  type KDocNode,
  type KDocNodeType,
} from "@docfabric/kdoc-tiptap";
import type { KdocDocumentDiffResult } from "./diff.ts";
import type {
  JSONContent,
  KdocDiffMergeChoice,
  KdocDiffMergeDecisions,
  KdocDiffSideInput,
} from "./types.ts";

const KDOC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

type NodeSpecMap = Record<
  string,
  {
    block: boolean;
    content: boolean;
    emptyContent: boolean;
    attrs: boolean;
    attrsRequired: boolean;
  }
>;

const specs = nodeSpecs as NodeSpecMap;

function cloneJson<T>(value: T): T {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function extractRawKdocBlocks(
  side:
    | KDocDocument
    | KdocDiffSideInput
    | readonly JSONContent[]
    | null
    | undefined,
): readonly KDocNode[] | null {
  if (!side || typeof side !== "object") return null;
  if (Array.isArray(side)) return null;
  if (
    "schema" in side &&
    (side as { schema?: unknown }).schema === "kdoc" &&
    Array.isArray((side as { content?: unknown }).content)
  ) {
    return (side as KDocDocument).content;
  }
  if (
    "format" in side &&
    side.format === "kdoc" &&
    side.content &&
    typeof side.content === "object" &&
    Array.isArray((side.content as { content?: unknown }).content)
  ) {
    return (side.content as KDocDocument).content;
  }
  return null;
}

function normalizeMark(raw: unknown): KDocMark | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.type !== "string" || !obj.type) return null;
  const type =
    obj.type === "strong" ? "bold" : obj.type === "em" ? "italic" : obj.type;
  if (
    type === "bold" ||
    type === "italic" ||
    type === "underline" ||
    type === "strike" ||
    type === "code"
  ) {
    return { type };
  }
  if (obj.attrs && typeof obj.attrs === "object" && !Array.isArray(obj.attrs)) {
    const cleaned = Object.fromEntries(
      Object.entries(obj.attrs as Record<string, unknown>).filter(
        ([, v]) => v !== null && v !== undefined,
      ),
    );
    if (Object.keys(cleaned).length > 0) {
      return { type, attrs: cleaned } as KDocMark;
    }
  }
  if (type === "highlight") {
    return { type: "highlight" };
  }
  return { type } as KDocMark;
}

/**
 * 将 Diff 使用的 `JSONContent`（Tiptap 结构或 KDoc 节点）规范化为标准 `KDocNode`。
 */
export function diffNodeToKdocNode(node: JSONContent): KDocNode {
  const rawType = typeof node.type === "string" ? node.type : "paragraph";
  const type = (
    rawType === "horizontalRule" ? "divider" : rawType
  ) as KDocNodeType;
  const spec = specs[type];

  const out: KDocNode = { type };

  // Block id may sit on `node.id` (raw KDoc) or `node.attrs.id` (Tiptap JSONContent).
  const rawAttrs =
    node.attrs && typeof node.attrs === "object" && !Array.isArray(node.attrs)
      ? (node.attrs as Record<string, unknown>)
      : undefined;
  const rawId =
    typeof (node as { id?: unknown }).id === "string"
      ? (node as { id?: string }).id
      : typeof rawAttrs?.id === "string"
        ? rawAttrs.id
        : undefined;

  if (spec?.block && rawId) {
    out.id = rawId;
  }

  if (rawAttrs && (!spec || spec.attrs)) {
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawAttrs)) {
      if (k === "id" || v === null || v === undefined) continue;
      cleaned[k] = cloneJson(v);
    }
    if (Object.keys(cleaned).length > 0 || spec?.attrsRequired) {
      out.attrs = cleaned as KDocNode["attrs"];
    }
  } else if (spec?.attrsRequired) {
    out.attrs = {};
  }

  if (Array.isArray(node.content)) {
    out.content = node.content.map((child) => diffNodeToKdocNode(child));
  } else if (spec?.content && spec.emptyContent) {
    out.content = [];
  }

  if (type === "text" || typeof node.text === "string") {
    out.text = typeof node.text === "string" ? node.text : "";
    if (Array.isArray(node.marks) && node.marks.length > 0) {
      const normalizedMarks = node.marks
        .map(normalizeMark)
        .filter((m): m is KDocMark => m !== null);
      if (normalizedMarks.length > 0) {
        out.marks = normalizedMarks;
      }
    }
  }

  return out;
}

function stripUndefinedProps(node: KDocNode): KDocNode {
  const out: KDocNode = { ...node };
  if (out.attrs && typeof out.attrs === "object" && !Array.isArray(out.attrs)) {
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(out.attrs as Record<string, unknown>)) {
      if (v === undefined) continue;
      cleaned[k] = v;
    }
    if (Object.keys(cleaned).length > 0 || specs[out.type]?.attrsRequired) {
      out.attrs = cleaned as KDocNode["attrs"];
    } else {
      delete out.attrs;
    }
  }
  if (Array.isArray(out.content)) {
    out.content = out.content.map(stripUndefinedProps);
  }
  return out;
}

function resolveSideNode(
  rawBlocks: readonly KDocNode[] | null,
  sideIndex: number | null,
  diffNode: JSONContent | undefined,
): KDocNode | null {
  if (rawBlocks && sideIndex !== null && rawBlocks[sideIndex]) {
    return stripUndefinedProps(cloneJson(rawBlocks[sideIndex]));
  }
  if (diffNode) {
    return diffNodeToKdocNode(diffNode);
  }
  return null;
}

function makeUniqueId(
  preferred: string | undefined,
  seen: Set<string>,
  seqRef: { value: number },
  fallbackPrefix: string,
): string {
  if (preferred && KDOC_ID_RE.test(preferred) && !seen.has(preferred)) {
    seen.add(preferred);
    return preferred;
  }
  const baseRaw =
    preferred && /^[A-Za-z0-9]/.test(preferred)
      ? preferred.replace(/[^A-Za-z0-9_-]/g, "_")
      : fallbackPrefix;
  while (true) {
    seqRef.value += 1;
    const suffix = `_m${seqRef.value}`;
    const maxBaseLen = Math.max(1, 128 - suffix.length);
    const candidate = `${baseRaw.slice(0, maxBaseLen)}${suffix}`;
    if (!seen.has(candidate)) {
      seen.add(candidate);
      return candidate;
    }
  }
}

function deduplicateTreeIdsAndOccurrences(nodes: KDocNode[]): KDocNode[] {
  const seenIds = new Set<string>();
  const seenOccurrences = new Set<string>();
  const idSeq = { value: 0 };
  const occSeq = { value: 0 };

  // Track documentLink occurrenceId remapping inside contiguous runs so split marks stay consistent.
  const visit = (node: KDocNode): KDocNode => {
    const spec = specs[node.type];
    const next: KDocNode = { ...node };
    if (spec?.block) {
      next.id = makeUniqueId(next.id, seenIds, idSeq, "blk");
    }
    if (Array.isArray(next.content)) {
      // Track active occurrenceIds within this container's inline sequence.
      const localOccMap = new Map<string, string>();
      const endedInContainer = new Set<string>();
      const nextChildren: KDocNode[] = [];
      for (const child of next.content) {
        if (child.type === "text" && Array.isArray(child.marks)) {
          const activeRawOccs = new Set<string>();
          const remappedMarks = child.marks.map((mark) => {
            if (mark.type !== "documentLink") return mark;
            const rawOcc = mark.attrs.occurrenceId;
            activeRawOccs.add(rawOcc);
            let mapped = localOccMap.get(rawOcc);
            if (!mapped || endedInContainer.has(rawOcc)) {
              mapped = makeUniqueId(rawOcc, seenOccurrences, occSeq, "dl");
              localOccMap.set(rawOcc, mapped);
              endedInContainer.delete(rawOcc);
            }
            if (mapped === rawOcc) return mark;
            return {
              ...mark,
              attrs: {
                ...mark.attrs,
                occurrenceId: mapped,
              },
            };
          });
          for (const prevOcc of localOccMap.keys()) {
            if (!activeRawOccs.has(prevOcc)) {
              endedInContainer.add(prevOcc);
            }
          }
          nextChildren.push({ ...child, marks: remappedMarks });
        } else {
          // Non-text inline/block interrupts a contiguous documentLink run.
          for (const prevOcc of localOccMap.keys()) {
            endedInContainer.add(prevOcc);
          }
          nextChildren.push(visit(child));
        }
      }
      next.content = nextChildren;
    }
    return next;
  };

  return nodes.map(visit);
}

/**
 * 根据逐块决策表将 `left` 与 `right` 合并为合法的 `KDocDocument`：
 * - `unchanged` 保留左侧节点（缺省兜底右侧）；
 * - `added` 仅在决策为 `"right"` 时保留；
 * - `removed` 仅在决策为 `"left"` 时保留；
 * - `modified` 依决策取左/右；
 * - `moved` / `moved_and_modified` 选 `"right"` 保持右序、选 `"left"` 按 `leftIndex` 归位；
 * - 全树块 ID 与跨块 `documentLink.occurrenceId` 自动去重；
 * - 始终强制通过 `validateKdocDocument`（KDoc V1 Schema + 嵌套 + 引用语义校验），
 *   不提供任何跳过校验的选项。
 */
export function mergeKdocDiff(
  left: KDocDocument | KdocDiffSideInput | readonly JSONContent[],
  right: KDocDocument | KdocDiffSideInput | readonly JSONContent[],
  diffResult: KdocDocumentDiffResult,
  decisions: KdocDiffMergeDecisions = {},
): KDocDocument {
  const defaultChoice: KdocDiffMergeChoice = "left";
  const rawLeft = extractRawKdocBlocks(left);
  const rawRight = extractRawKdocBlocks(right);

  interface PlacedItem {
    node: KDocNode;
    leftIndex: number | null;
  }

  const mergedItems: PlacedItem[] = [];
  const repositionedLeftMoved: Array<{ node: KDocNode; leftIndex: number }> =
    [];

  for (const block of diffResult.blocks) {
    const choice: KdocDiffMergeChoice =
      decisions[block.anchorId] ?? defaultChoice;
    const leftNode = resolveSideNode(rawLeft, block.leftIndex, block.left);
    const rightNode = resolveSideNode(rawRight, block.rightIndex, block.right);

    switch (block.status) {
      case "unchanged": {
        const chosen = leftNode ?? rightNode;
        if (chosen) {
          mergedItems.push({ node: chosen, leftIndex: block.leftIndex });
        }
        break;
      }
      case "added": {
        if (choice === "right" && rightNode) {
          mergedItems.push({ node: rightNode, leftIndex: block.leftIndex });
        }
        break;
      }
      case "removed": {
        if (choice === "left" && leftNode) {
          mergedItems.push({ node: leftNode, leftIndex: block.leftIndex });
        }
        break;
      }
      case "modified": {
        const chosen =
          choice === "right"
            ? (rightNode ?? leftNode)
            : (leftNode ?? rightNode);
        if (chosen) {
          mergedItems.push({ node: chosen, leftIndex: block.leftIndex });
        }
        break;
      }
      case "moved":
      case "moved_and_modified": {
        if (choice === "right") {
          const chosen = rightNode ?? leftNode;
          if (chosen) {
            mergedItems.push({ node: chosen, leftIndex: null });
          }
        } else if (leftNode) {
          if (block.leftIndex !== null) {
            repositionedLeftMoved.push({
              node: leftNode,
              leftIndex: block.leftIndex,
            });
          } else {
            mergedItems.push({ node: leftNode, leftIndex: null });
          }
        }
        break;
      }
    }
  }

  // Re-insert left-chosen moved blocks in ascending leftIndex order so selecting
  // "left" for every block faithfully restores the original left sequence.
  repositionedLeftMoved.sort((a, b) => a.leftIndex - b.leftIndex);
  for (const moved of repositionedLeftMoved) {
    let insertAt = mergedItems.length;
    for (let i = 0; i < mergedItems.length; i += 1) {
      const itemLeft = mergedItems[i].leftIndex;
      if (itemLeft !== null && itemLeft > moved.leftIndex) {
        insertAt = i;
        break;
      }
    }
    mergedItems.splice(insertAt, 0, {
      node: moved.node,
      leftIndex: moved.leftIndex,
    });
  }

  const content = deduplicateTreeIdsAndOccurrences(
    mergedItems.map((item) => item.node),
  );
  const candidate: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content,
  };

  const validated = validateKdocDocument(candidate);
  if (!validated.ok) {
    const summary = validated.issues
      .slice(0, 8)
      .map((i) => `${i.path || "/"} [${i.code}] ${i.message}`)
      .join("; ");
    throw new Error(
      `mergeKdocDiff produced invalid KDoc V1 document: ${summary}`,
    );
  }
  return validated.value;
}
