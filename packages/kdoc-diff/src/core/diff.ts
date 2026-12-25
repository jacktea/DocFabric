// 任意两版 KDoc / Tiptap JSON 的结构化差异引擎。
// 1. 完整保留 diffKdocBlocks / kdocBlockText / lineDiff / inlineTextDiff / tokenizeForDiff 向后兼容；
// 2. 提供 buildKdocDocumentDiff：两阶段块匹配（稳定 ID + 局部窗口中英文 bigram Dice 相似度）、
//    LCS 保序合并（删除块原地留在原章节）、默认折叠未变更块并强制保留变更祖先 H1～H3 标题、
//    覆盖全 19 类 KDoc 块与 inline marks 的结构化递归对比（含表格二维对齐与重构兜底、
//    代码块 Git 行号与折叠、列表/待办/步骤/容器/Tabs/资源引用/纯格式语义摘要）。
import type { JSONContent } from "./types.ts";
import {
  CALLOUT_LABELS,
  EMBED_PROVIDER_LABELS,
  computeHeadingNumbers,
  type KDocNode,
} from "@docfabric/kdoc-renderer";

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

const HEX6_PATTERN = /^#[0-9a-fA-F]{6}$/;

const normalizeHex6 = (value: unknown): unknown =>
  typeof value === "string" && HEX6_PATTERN.test(value)
    ? value.toUpperCase()
    : value;

function canonicalizeMark(mark: unknown): Record<string, unknown> | null {
  if (!mark || typeof mark !== "object" || Array.isArray(mark)) return null;
  const raw = mark as Record<string, unknown>;
  if (typeof raw.type !== "string" || !raw.type) return null;
  const type =
    raw.type === "strong" ? "bold" : raw.type === "em" ? "italic" : raw.type;
  const rawAttrs =
    raw.attrs && typeof raw.attrs === "object" && !Array.isArray(raw.attrs)
      ? (raw.attrs as Record<string, unknown>)
      : undefined;
  const attrs: Record<string, unknown> = {};
  if (rawAttrs) {
    for (const [k, v] of Object.entries(rawAttrs)) {
      if (v === undefined) continue;
      if (type === "highlight") {
        if (k === "opacity" && v === 100) continue;
        attrs[k] = k === "color" ? normalizeHex6(v) : v;
      } else if (type === "textStyle") {
        attrs[k] = k === "color" ? normalizeHex6(v) : v;
      } else {
        attrs[k] = v;
      }
    }
  }
  return Object.keys(attrs).length > 0 ? { type, attrs } : { type };
}

function canonicalMarksArray(
  marks: unknown,
): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(marks) || marks.length === 0) return undefined;
  const keyed = new Map<string, Record<string, unknown>>();
  for (const m of marks) {
    const canon = canonicalizeMark(m);
    if (!canon) continue;
    const key = `${String(canon.type)}:${stable(canon.attrs ?? {})}`;
    if (!keyed.has(key)) keyed.set(key, canon);
  }
  if (keyed.size === 0) return undefined;
  return [...keyed.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, val]) => val);
}

function canonicalMarkKey(marks: unknown): string {
  const canon = canonicalMarksArray(marks);
  if (!canon || canon.length === 0) return "";
  return canon
    .map((m) => `${String(m.type)}:${stable(m.attrs ?? {})}`)
    .join(",");
}

function canonicalizeAttrsForType(
  type: string,
  rawAttrs: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const numberingEnabled = rawAttrs.numbering === true;
  for (const [k, v] of Object.entries(rawAttrs)) {
    if (k === "id" || v === undefined) continue;
    switch (type) {
      case "paragraph":
        if (k === "align" && v === "left") continue;
        if (k === "indent" && v === 0) continue;
        out[k] = v;
        break;
      case "heading":
        if (k === "align" && v === "left") continue;
        if (k === "indent" && v === 0) continue;
        if (k === "numbering" && v === false) continue;
        if (k === "numberingStart" && !numberingEnabled) continue;
        out[k] = v;
        break;
      case "orderedList":
        if (k === "start" && v === 1) continue;
        out[k] = v;
        break;
      case "tableCell":
      case "tableHeader":
        if ((k === "colspan" || k === "rowspan") && v === 1) continue;
        if ((k === "backgroundOpacity" || k === "borderOpacity") && v === 100) {
          continue;
        }
        if (k === "backgroundColor" || k === "borderColor") {
          out[k] = normalizeHex6(v);
        } else {
          out[k] = v;
        }
        break;
      case "table":
        if (k === "borderOpacity" && v === 100) continue;
        out[k] = k === "borderColor" ? normalizeHex6(v) : v;
        break;
      case "image":
        if (k === "align" && v === "left") continue;
        out[k] = v;
        break;
      case "mathBlock":
      case "mermaidBlock":
      case "drawingBlock":
        if (k === "align" && v === "center") continue;
        out[k] = v;
        break;
      default:
        out[k] = v;
        break;
    }
  }
  return out;
}

function canonicalizeNodeWithoutId(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    let prevTextMarkKey: string | null = null;
    for (const item of value) {
      const canon = canonicalizeNodeWithoutId(item);
      if (
        canon &&
        typeof canon === "object" &&
        !Array.isArray(canon) &&
        (canon as Record<string, unknown>).type === "text"
      ) {
        const rec = canon as Record<string, unknown>;
        const text = typeof rec.text === "string" ? rec.text : "";
        if (!text) continue;
        const markKey = canonicalMarkKey(rec.marks);
        const prev = out[out.length - 1] as Record<string, unknown> | undefined;
        if (prev && prev.type === "text" && prevTextMarkKey === markKey) {
          prev.text = `${String(prev.text ?? "")}${text}`;
          continue;
        }
        out.push({ ...rec });
        prevTextMarkKey = markKey;
        continue;
      }
      prevTextMarkKey = null;
      out.push(canon);
    }
    return out;
  }
  const raw = value as Record<string, unknown>;
  const rawType = typeof raw.type === "string" ? raw.type : "";
  const type = rawType === "horizontalRule" ? "divider" : rawType;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "id" || v === undefined) continue;
    if (k === "type") {
      out.type = type;
    } else if (k === "attrs") {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const cleaned = canonicalizeAttrsForType(
          type,
          v as Record<string, unknown>,
        );
        if (Object.keys(cleaned).length > 0) {
          out.attrs = cleaned;
        }
      }
    } else if (k === "marks" && type === "text") {
      const cleanedMarks = canonicalMarksArray(v);
      if (cleanedMarks && cleanedMarks.length > 0) {
        out.marks = cleanedMarks;
      }
    } else if (k === "content") {
      out.content = canonicalizeNodeWithoutId(v);
    } else {
      out[k] = canonicalizeNodeWithoutId(v);
    }
  }
  return out;
}

const canonicalStableWithoutId = (value: unknown): string =>
  stable(canonicalizeNodeWithoutId(value));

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
  const a = (left ?? "").split("\n");
  const b = (right ?? "").split("\n");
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

/* ============================================================================
 * P2-T099 结构化 KDoc Diff 核心引擎
 * ========================================================================== */

export type KdocBlockDiffStatus =
  | "unchanged"
  | "modified"
  | "added"
  | "removed"
  | "moved"
  | "moved_and_modified";

export type KdocMatchSource = "id" | "similarity" | "left_only" | "right_only";

export interface KdocSemanticBadge {
  category:
    | "format"
    | "link"
    | "attribute"
    | "layout"
    | "resource"
    | "structure"
    | "state";
  label: string;
  before?: string;
  after?: string;
}

export interface KdocInlineMarkSummary {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface KdocInlineRun {
  kind: "text" | "hardBreak" | "mention" | "inlineMath";
  text: string;
  marks: KdocInlineMarkSummary[];
  userId?: string;
  latex?: string;
}

export type KdocRichInlineOp =
  | {
      kind: "same";
      nodeKind: "text" | "hardBreak" | "mention" | "inlineMath";
      text: string;
      marks: KdocInlineMarkSummary[];
      userId?: string;
      latex?: string;
    }
  | {
      kind: "removed" | "added";
      nodeKind: "text" | "hardBreak" | "mention" | "inlineMath";
      text: string;
      marks: KdocInlineMarkSummary[];
      userId?: string;
      latex?: string;
    }
  | {
      kind: "format_changed";
      nodeKind: "text";
      text: string;
      leftMarks: KdocInlineMarkSummary[];
      rightMarks: KdocInlineMarkSummary[];
      formatSummary: string;
    };

export interface KdocParagraphDiffDetail {
  kind: "text";
  leftAlign: string;
  rightAlign: string;
  leftIndent: number;
  rightIndent: number;
  leftLevel?: number;
  rightLevel?: number;
  leftNumbering?: boolean;
  rightNumbering?: boolean;
  leftNumberingStart?: number;
  rightNumberingStart?: number;
  leftHeadingNumber?: string;
  rightHeadingNumber?: string;
  leftPlainText: string;
  rightPlainText: string;
  spans: InlineDiffSpan[];
  richOps?: KdocRichInlineOp[];
  textChanged: boolean;
  formatOnlyChanged: boolean;
  leftRuns: KdocInlineRun[];
  rightRuns: KdocInlineRun[];
}

export interface KdocTableCellInfo {
  type: "tableCell" | "tableHeader";
  colspan: number;
  rowspan: number;
  colwidth?: number[];
  backgroundColor?: string;
  backgroundOpacity?: number;
  borderStyle?: string;
  borderWidth?: number;
  borderColor?: string;
  borderOpacity?: number;
  plainText: string;
  content: JSONContent[];
}

export interface KdocTableCellDiff {
  status: "unchanged" | "modified" | "added" | "removed";
  columnStatus: "kept" | "added" | "removed";
  left?: KdocTableCellInfo;
  right?: KdocTableCellInfo;
  spans?: InlineDiffSpan[];
  richOps?: KdocRichInlineOp[];
  childBlocks?: KdocBlockDiff[];
  badges: KdocSemanticBadge[];
}

export interface KdocTableColumnInfo {
  index: number;
  status: "kept" | "added" | "removed";
  leftIndex: number | null;
  rightIndex: number | null;
  leftHeader?: string;
  rightHeader?: string;
}

export interface KdocTableRowDiff {
  rowIndex: number;
  status: "unchanged" | "modified" | "added" | "removed";
  leftRowIndex: number | null;
  rightRowIndex: number | null;
  isHeader: boolean;
  cells: KdocTableCellDiff[];
  collapsibleGroupId?: string;
}

export type KdocTableRowSegment =
  | { kind: "row"; row: KdocTableRowDiff }
  | {
      kind: "collapsed_rows";
      id: string;
      count: number;
      rows: KdocTableRowDiff[];
    };

export interface KdocTableDiffDetail {
  kind: "table";
  layoutRebuilt: boolean;
  rebuiltReason?: "merge_span_changed" | "topology_rebuilt";
  columns: KdocTableColumnInfo[];
  rows: KdocTableRowDiff[];
  rowSegments: KdocTableRowSegment[];
  leftNormalizedRows: KdocTableCellInfo[][];
  rightNormalizedRows: KdocTableCellInfo[][];
  badges: KdocSemanticBadge[];
  stats: {
    rowsAdded: number;
    rowsRemoved: number;
    rowsModified: number;
    colsAdded: number;
    colsRemoved: number;
    cellsModified: number;
  };
}

export interface KdocCodeDiffLine {
  kind: "unchanged" | "removed" | "added";
  oldLineNumber: number | null;
  newLineNumber: number | null;
  text: string;
  inlineSpans?: InlineDiffSpan[];
}

export type KdocCodeDiffSegment =
  | { kind: "line"; line: KdocCodeDiffLine }
  | {
      kind: "collapsed_lines";
      id: string;
      count: number;
      lines: KdocCodeDiffLine[];
    };

export interface KdocCodeBlockDiffDetail {
  kind: "codeBlock";
  leftLanguage: string;
  rightLanguage: string;
  languageChanged: boolean;
  lines: KdocCodeDiffLine[];
  segments: KdocCodeDiffSegment[];
  truncated: boolean;
  stats: {
    added: number;
    removed: number;
    unchanged: number;
  };
}

export interface KdocMermaidDiffDetail {
  kind: "mermaidBlock";
  leftCode: string;
  rightCode: string;
  leftAlign: "left" | "center" | "right";
  rightAlign: "left" | "center" | "right";
  alignChanged: boolean;
  lines: KdocCodeDiffLine[];
  segments: KdocCodeDiffSegment[];
  truncated: boolean;
  stats: {
    added: number;
    removed: number;
    unchanged: number;
  };
}

export interface KdocListItemDiff {
  id: string;
  itemType: "listItem" | "taskItem" | "step";
  status: KdocBlockDiffStatus;
  matchedBy: KdocMatchSource;
  similarityScore?: number;
  leftNumber?: number;
  rightNumber?: number;
  leftChecked?: boolean;
  rightChecked?: boolean;
  checkedChanged?: boolean;
  badges: KdocSemanticBadge[];
  children: KdocBlockDiff[];
  left?: JSONContent;
  right?: JSONContent;
}

export interface KdocListDiffDetail {
  kind: "list";
  listType: "bulletList" | "orderedList" | "taskList" | "steps";
  leftStart?: number;
  rightStart?: number;
  startChanged: boolean;
  items: KdocListItemDiff[];
}

export interface KdocContainerDiffDetail {
  kind: "container";
  containerType: "section" | "callout" | "blockquote" | "details";
  leftCalloutKind?: string;
  rightCalloutKind?: string;
  leftSummary?: string;
  rightSummary?: string;
  summarySpans?: InlineDiffSpan[];
  defaultOpen: boolean;
  children: KdocBlockDiff[];
}

export interface KdocTabDiffItem {
  id: string;
  status: KdocBlockDiffStatus;
  matchedBy: KdocMatchSource;
  similarityScore?: number;
  marker: "•" | "+" | "-" | "~" | null;
  leftLabel?: string;
  rightLabel?: string;
  labelSpans?: InlineDiffSpan[];
  labelChanged: boolean;
  hasChanges: boolean;
  children: KdocBlockDiff[];
  left?: JSONContent;
  right?: JSONContent;
}

export interface KdocTabsDiffDetail {
  kind: "tabs";
  tabs: KdocTabDiffItem[];
  defaultSelectedIndex: number;
  changedTabIndices: number[];
}

export interface KdocColumnDiffItem {
  id: string;
  index: number;
  status: KdocBlockDiffStatus;
  matchedBy: KdocMatchSource;
  similarityScore?: number;
  leftWidth?: number;
  rightWidth?: number;
  widthChanged: boolean;
  badges: KdocSemanticBadge[];
  children: KdocBlockDiff[];
  left?: JSONContent;
  right?: JSONContent;
}

export interface KdocColumnsDiffDetail {
  kind: "columns";
  leftGap?: number;
  rightGap?: number;
  gapChanged: boolean;
  columns: KdocColumnDiffItem[];
}

export interface KdocImageSideInfo {
  assetId: string;
  src?: string;
  altText?: string;
  altTextMode: "default" | "empty_override" | "custom";
  width?: number;
  height?: number;
  align: "left" | "center" | "right";
}

export interface KdocImageDiffDetail {
  kind: "image";
  assetIdChanged: boolean;
  srcChanged?: boolean;
  left?: KdocImageSideInfo;
  right?: KdocImageSideInfo;
}

export interface KdocDrawingSideInfo {
  drawingId: string;
  version: number;
  title?: string;
  width?: number;
  align: "left" | "center" | "right";
}

export interface KdocDrawingDiffDetail {
  kind: "drawingBlock";
  drawingIdChanged: boolean;
  versionChanged: boolean;
  titleChanged: boolean;
  widthChanged: boolean;
  alignChanged: boolean;
  left?: KdocDrawingSideInfo;
  right?: KdocDrawingSideInfo;
}

export interface KdocResourceDiffDetail {
  kind:
    | "attachment"
    | "snippetRef"
    | "documentRef"
    | "documentInclude"
    | "apiRef"
    | "embed"
    | "mathBlock"
    | "divider"
    | "unknown";
  leftAttrs?: Record<string, unknown>;
  rightAttrs?: Record<string, unknown>;
  children?: KdocBlockDiff[];
}

export type KdocBlockDiffDetail =
  | KdocParagraphDiffDetail
  | KdocTableDiffDetail
  | KdocCodeBlockDiffDetail
  | KdocMermaidDiffDetail
  | KdocListDiffDetail
  | KdocContainerDiffDetail
  | KdocTabsDiffDetail
  | KdocColumnsDiffDetail
  | KdocImageDiffDetail
  | KdocDrawingDiffDetail
  | KdocResourceDiffDetail;

export interface KdocBlockDiff {
  anchorId: string;
  blockId: string | null;
  key: string;
  type: string;
  leftType?: string;
  rightType?: string;
  status: KdocBlockDiffStatus;
  matchedBy: KdocMatchSource;
  similarityScore?: number;
  leftIndex: number | null;
  rightIndex: number | null;
  movedFromIndex?: number;
  movedToIndex?: number;
  headingLevel?: number;
  visibilityReason:
    | "changed"
    | "ancestor_heading"
    | "context"
    | "single_gap"
    | "expanded"
    | "collapsed";
  collapsedByDefault: boolean;
  collapseGroupId?: string;
  badges: KdocSemanticBadge[];
  detail: KdocBlockDiffDetail;
  left?: JSONContent;
  right?: JSONContent;
}

export type KdocDiffTimelineSegment =
  | { kind: "block"; block: KdocBlockDiff }
  | { kind: "collapsed"; id: string; count: number; blocks: KdocBlockDiff[] };

export interface KdocDiffOutlineItem {
  id: string;
  blockAnchorId: string;
  blockId: string | null;
  level: 1 | 2 | 3;
  text: string;
  status: KdocBlockDiffStatus;
  hasChanges: boolean;
  changeCount: number;
  dominantChange: "added" | "removed" | "modified" | "moved" | null;
  changeSummary: {
    added: number;
    modified: number;
    removed: number;
    moved: number;
  };
  collapseGroupId?: string;
}

export interface KdocDocumentDiffOptions {
  /** 是否开启阶段 2 局部窗口相似度二次配对，默认 true。 */
  enableSimilarityMatch?: boolean;
  /** 中英文 bigram Dice 相似度阈值，默认 0.45。 */
  similarityThreshold?: number;
  /** 相似度配对局部顺序窗口半径，默认 8。 */
  similarityWindow?: number;
  /** 是否默认折叠未变更上下文块，默认 true。 */
  collapseUnchanged?: boolean;
  /** 每个变更块前后保留的未变更块数量，默认 1。 */
  contextRadius?: number;
  /** 表格连续未变行超过此阈值时自动折叠中间行，默认 6。 */
  tableCollapseThreshold?: number;
  /** 表格长未变段首尾各保留的上下文行数，默认 2。 */
  tableContextRows?: number;
  /** 代码块连续未变行超过此阈值时自动折叠中间行，默认 6。 */
  codeCollapseThreshold?: number;
  /** 代码块折叠段前后保留的上下文行数，默认 3。 */
  codeContextLines?: number;
}

export interface KdocDocumentDiffResult {
  blocks: KdocBlockDiff[];
  segments: KdocDiffTimelineSegment[];
  outline: KdocDiffOutlineItem[];
  changedBlockIds: string[];
  stats: {
    total: number;
    unchanged: number;
    added: number;
    removed: number;
    modified: number;
    moved: number;
    similarityMatched: number;
    collapsedBlocks: number;
  };
}

interface ResolvedOptions {
  enableSimilarityMatch: boolean;
  similarityThreshold: number;
  similarityWindow: number;
  collapseUnchanged: boolean;
  contextRadius: number;
  tableCollapseThreshold: number;
  tableContextRows: number;
  codeCollapseThreshold: number;
  codeContextLines: number;
}

function resolveOptions(
  options: KdocDocumentDiffOptions | undefined,
): ResolvedOptions {
  return {
    enableSimilarityMatch: options?.enableSimilarityMatch ?? true,
    similarityThreshold: options?.similarityThreshold ?? 0.45,
    similarityWindow: Math.max(1, options?.similarityWindow ?? 8),
    collapseUnchanged: options?.collapseUnchanged ?? true,
    contextRadius: Math.max(0, options?.contextRadius ?? 1),
    tableCollapseThreshold: Math.max(2, options?.tableCollapseThreshold ?? 6),
    tableContextRows: Math.max(1, options?.tableContextRows ?? 2),
    codeCollapseThreshold: Math.max(2, options?.codeCollapseThreshold ?? 6),
    codeContextLines: Math.max(0, options?.codeContextLines ?? 3),
  };
}

const ALIGN_LABELS: Record<string, string> = {
  left: "左对齐",
  center: "居中",
  right: "右对齐",
  justify: "两端对齐",
};

const BORDER_STYLE_LABELS: Record<string, string> = {
  none: "无边框",
  solid: "实线",
  dashed: "虚线",
  dotted: "点线",
};

const MARK_LABELS: Record<string, string> = {
  bold: "加粗",
  italic: "斜体",
  underline: "下划线",
  strike: "删除线",
  code: "行内代码",
};

const COMPATIBLE_TEXT_TYPES = new Set(["paragraph", "heading", "blockquote"]);

function extractBlockId(node: JSONContent | undefined): string | null {
  if (!node) return null;
  const raw = node.attrs?.id ?? (node as { id?: unknown }).id;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function extractBlocksInput(
  input: JSONContent | readonly JSONContent[] | null | undefined,
): readonly JSONContent[] {
  if (!input) return [];
  if (Array.isArray(input)) return input;
  const doc = input as JSONContent;
  return Array.isArray(doc.content) ? doc.content : [];
}

function safeInlineTextDiff(before: string, after: string): InlineDiffSpan[] {
  if (before === after) {
    return before ? [{ kind: "same", text: before }] : [];
  }
  const spans = inlineTextDiff(before, after);
  if (spans) return spans;
  const fallback: InlineDiffSpan[] = [];
  if (before) fallback.push({ kind: "removed", text: before });
  if (after) fallback.push({ kind: "added", text: after });
  return fallback;
}

/** 计算中英文字符串的字符 2-gram Dice 相似度，返回 [0, 1]。 */
export function bigramDiceSimilarity(a: string, b: string): number {
  const normA = a.replace(/\s+/g, " ").trim();
  const normB = b.replace(/\s+/g, " ").trim();
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const profileA = buildTextBigramProfile(normA);
  const profileB = buildTextBigramProfile(normB);
  return bigramDiceProfiles(profileA, profileB);
}

interface TextBigramProfile {
  normalizedText: string;
  charCount: number;
  bigrams: Map<string, number> | null;
}

function buildTextBigramProfile(normalized: string): TextBigramProfile {
  const chars = Array.from(normalized);
  let bigrams: Map<string, number> | null = null;
  if (chars.length >= 2) {
    bigrams = new Map<string, number>();
    for (let i = 0; i < chars.length - 1; i += 1) {
      const gram = chars[i] + chars[i + 1];
      bigrams.set(gram, (bigrams.get(gram) ?? 0) + 1);
    }
  }
  return { normalizedText: normalized, charCount: chars.length, bigrams };
}

function bigramDiceProfiles(
  left: TextBigramProfile,
  right: TextBigramProfile,
): number {
  if (!left.normalizedText || !right.normalizedText) return 0;
  if (left.normalizedText === right.normalizedText) return 1;
  if (left.charCount < 2 || right.charCount < 2) return 0;
  const leftBigrams = left.bigrams;
  const rightBigrams = right.bigrams;
  if (!leftBigrams || !rightBigrams) return 0;
  let intersection = 0;
  const [smaller, larger] =
    leftBigrams.size <= rightBigrams.size
      ? [leftBigrams, rightBigrams]
      : [rightBigrams, leftBigrams];
  for (const [gram, count] of smaller) {
    const other = larger.get(gram);
    if (other) intersection += Math.min(count, other);
  }
  const total = left.charCount - 1 + right.charCount - 1;
  return total === 0 ? 0 : (2 * intersection) / total;
}

function extractInlineRuns(
  nodes: readonly JSONContent[] | undefined,
): KdocInlineRun[] {
  if (!nodes || nodes.length === 0) return [];
  const runs: KdocInlineRun[] = [];
  for (const child of nodes) {
    if (child.type === "hardBreak") {
      runs.push({ kind: "hardBreak", text: "\n", marks: [] });
    } else if (child.type === "mention") {
      const userId =
        typeof child.attrs?.userId === "string" ? child.attrs.userId : "";
      runs.push({
        kind: "mention",
        text: `@${userId}`,
        marks: [],
        userId,
      });
    } else if (child.type === "inlineMath") {
      const latex =
        typeof child.attrs?.latex === "string" ? child.attrs.latex : "";
      runs.push({
        kind: "inlineMath",
        text: `$${latex}$`,
        marks: [],
        latex,
      });
    } else if (typeof child.text === "string" && child.text.length > 0) {
      const marks: KdocInlineMarkSummary[] = (child.marks ?? [])
        .filter((m): m is NonNullable<typeof m> => Boolean(m && m.type))
        .map((m) => ({
          type:
            m.type === "strong" ? "bold" : m.type === "em" ? "italic" : m.type,
          ...(m.attrs ? { attrs: m.attrs as Record<string, unknown> } : {}),
        }));
      const markKey = canonicalMarkKey(marks);
      const prev = runs[runs.length - 1];
      if (
        prev &&
        prev.kind === "text" &&
        canonicalMarkKey(prev.marks) === markKey
      ) {
        prev.text += child.text;
      } else {
        runs.push({ kind: "text", text: child.text, marks });
      }
    }
  }
  return runs;
}

function runsToPlainText(runs: readonly KdocInlineRun[]): string {
  return runs.map((run) => run.text).join("");
}

function nodeReadableText(node: JSONContent | undefined): string {
  if (!node) return "";
  switch (node.type) {
    case "text":
      return typeof node.text === "string" ? node.text : "";
    case "hardBreak":
      return "\n";
    case "mention": {
      const uid =
        typeof node.attrs?.userId === "string" ? node.attrs.userId : "";
      return `@${uid}`;
    }
    case "paragraph":
    case "heading":
      return runsToPlainText(extractInlineRuns(node.content));
    case "codeBlock":
      return (node.content ?? []).map((c) => c.text ?? "").join("\n");
    case "image": {
      const alt =
        typeof node.attrs?.altText === "string" ? node.attrs.altText : "";
      const assetId =
        typeof node.attrs?.assetId === "string" ? node.attrs.assetId : "";
      const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
      return [alt, assetId || src].filter(Boolean).join(" ");
    }
    case "attachment":
      return typeof node.attrs?.assetId === "string" ? node.attrs.assetId : "";
    case "snippetRef":
      return typeof node.attrs?.snippetId === "string"
        ? node.attrs.snippetId
        : "";
    case "documentRef":
      return [node.attrs?.documentId, node.attrs?.blockId]
        .filter((v): v is string => typeof v === "string" && v.length > 0)
        .join("#");
    case "documentInclude": {
      const docId =
        typeof node.attrs?.documentId === "string" ? node.attrs.documentId : "";
      const rev =
        typeof node.attrs?.revision === "number"
          ? `@${node.attrs.revision}`
          : "";
      const blk =
        typeof node.attrs?.blockId === "string" && node.attrs.blockId
          ? `#${node.attrs.blockId}`
          : "";
      return `${docId}${rev}${blk}`;
    }
    case "apiRef":
      return [node.attrs?.apiDefinitionId, node.attrs?.operationId]
        .filter((v): v is string => typeof v === "string" && v.length > 0)
        .join("#");
    case "embed":
      return [node.attrs?.provider, node.attrs?.resourceId]
        .filter((v): v is string => typeof v === "string" && v.length > 0)
        .join(":");
    case "mathBlock":
      return typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
    case "mermaidBlock":
      return typeof node.attrs?.code === "string" ? node.attrs.code : "";
    case "drawingBlock": {
      const title =
        typeof node.attrs?.title === "string" ? node.attrs.title : "";
      const drawingId =
        typeof node.attrs?.drawingId === "string" ? node.attrs.drawingId : "";
      const version =
        typeof node.attrs?.version === "number" ? `v${node.attrs.version}` : "";
      return [title, drawingId, version].filter(Boolean).join(" ");
    }
    case "inlineMath":
      return typeof node.attrs?.latex === "string"
        ? `$${node.attrs.latex}$`
        : "";
    case "details": {
      const summary =
        typeof node.attrs?.summary === "string" ? node.attrs.summary : "";
      const body = (node.content ?? []).map(nodeReadableText).join(" ");
      return [summary, body].filter(Boolean).join(" ");
    }
    case "tab": {
      const label =
        typeof node.attrs?.label === "string" ? node.attrs.label : "";
      const body = (node.content ?? []).map(nodeReadableText).join(" ");
      return [label, body].filter(Boolean).join(" ");
    }
    default:
      return (node.content ?? [])
        .map(nodeReadableText)
        .filter(Boolean)
        .join(" ");
  }
}

function areBlockTypesCompatible(
  leftType: string | undefined,
  rightType: string | undefined,
): boolean {
  if (!leftType || !rightType) return false;
  if (leftType === rightType) {
    return leftType !== "divider" && leftType !== "horizontalRule";
  }
  return (
    COMPATIBLE_TEXT_TYPES.has(leftType) && COMPATIBLE_TEXT_TYPES.has(rightType)
  );
}

interface AlignedPair {
  leftIndex: number;
  rightIndex: number;
  matchedBy: "id" | "similarity";
  similarityScore?: number;
}

function lcsIncreasingPairs(pairs: readonly AlignedPair[]): AlignedPair[] {
  if (pairs.length === 0) return [];
  const sorted = [...pairs].sort((a, b) => a.leftIndex - b.leftIndex);
  const n = sorted.length;
  if (n === 1) return sorted;

  // O(N log N) longest strictly increasing subsequence over rightIndex.
  // The previous O(N^2) double loop made large keyless documents quadratic.
  const rightValues = sorted.map((pair) => pair.rightIndex);
  const uniqueValues = [...new Set(rightValues)].sort((a, b) => a - b);
  const rankOf = new Map<number, number>();
  for (let i = 0; i < uniqueValues.length; i += 1) {
    rankOf.set(uniqueValues[i], i + 1);
  }

  // Fenwick tree storing (bestLength, earliestIndex) for ranks <= r.
  const size = uniqueValues.length;
  const treeLen = new Int32Array(size + 1);
  const treePos = new Int32Array(size + 1).fill(-1);
  const query = (rank: number): { len: number; pos: number } => {
    let len = 0;
    let pos = -1;
    for (let i = rank; i > 0; i -= i & -i) {
      if (treeLen[i] > len || (treeLen[i] === len && treePos[i] < pos)) {
        len = treeLen[i];
        pos = treePos[i];
      } else if (pos === -1 && treeLen[i] === 0) {
        pos = treePos[i];
      }
    }
    return { len, pos };
  };
  const update = (rank: number, len: number, pos: number) => {
    for (let i = rank; i <= size; i += i & -i) {
      if (len > treeLen[i] || (len === treeLen[i] && pos < treePos[i])) {
        treeLen[i] = len;
        treePos[i] = pos;
      }
    }
  };

  const dp = new Int32Array(n);
  const prev = new Int32Array(n).fill(-1);
  let bestLen = 0;
  let bestEnd = -1;
  for (let i = 0; i < n; i += 1) {
    const rank = rankOf.get(sorted[i].rightIndex)!;
    const before = query(rank - 1);
    dp[i] = before.len + 1;
    prev[i] = before.pos;
    if (dp[i] > bestLen) {
      bestLen = dp[i];
      bestEnd = i;
    }
    update(rank, dp[i], i);
  }

  const out: AlignedPair[] = [];
  let cursor = bestEnd;
  while (cursor !== -1) {
    out.push(sorted[cursor]);
    cursor = prev[cursor];
  }
  out.reverse();
  return out;
}

interface AlignmentInputItem {
  node: JSONContent;
  index: number;
  explicitId: string | null;
  type: string;
}

function assignFallbackMatchesWithoutIds(
  leftItems: readonly AlignmentInputItem[],
  rightItems: readonly AlignmentInputItem[],
  enableSimilarityMatch: boolean,
): AlignedPair[] {
  // Match exact identical keyless nodes in LCS order first so unchanged keyless blocks stay anchored.
  const leftSig = leftItems.map((item) => stable(item.node));
  const rightSig = rightItems.map((item) => stable(item.node));
  const matchedLeft = new Set<number>();
  const matchedRight = new Set<number>();
  const pairs: AlignedPair[] = [];

  if (leftItems.length * rightItems.length <= 250000) {
    const cols = rightItems.length + 1;
    const dp = new Int32Array((leftItems.length + 1) * cols);
    for (let i = leftItems.length - 1; i >= 0; i -= 1) {
      const row = i * cols;
      const nextRow = (i + 1) * cols;
      for (let j = rightItems.length - 1; j >= 0; j -= 1) {
        const matchExact =
          !leftItems[i].explicitId &&
          !rightItems[j].explicitId &&
          leftSig[i] === rightSig[j];
        dp[row + j] = matchExact
          ? dp[nextRow + j + 1] + 1
          : Math.max(dp[nextRow + j], dp[row + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < leftItems.length && j < rightItems.length) {
      const matchExact =
        !leftItems[i].explicitId &&
        !rightItems[j].explicitId &&
        leftSig[i] === rightSig[j];
      if (matchExact) {
        pairs.push({
          leftIndex: leftItems[i].index,
          rightIndex: rightItems[j].index,
          matchedBy: "id",
        });
        matchedLeft.add(leftItems[i].index);
        matchedRight.add(rightItems[j].index);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        i += 1;
      } else {
        j += 1;
      }
    }
  }

  // If similarity matching is disabled, fall back to positional same-type pairing for keyless nodes.
  if (!enableSimilarityMatch) {
    const usedR = new Set(matchedRight);
    for (const lItem of leftItems) {
      if (lItem.explicitId || matchedLeft.has(lItem.index)) continue;
      const candidate = rightItems.find(
        (rItem) =>
          !rItem.explicitId &&
          !usedR.has(rItem.index) &&
          rItem.type === lItem.type,
      );
      if (candidate) {
        pairs.push({
          leftIndex: lItem.index,
          rightIndex: candidate.index,
          matchedBy: "id",
        });
        usedR.add(candidate.index);
      }
    }
  }
  return pairs;
}

interface TimelineSlot {
  kind: "matched" | "removed" | "added";
  leftIndex: number | null;
  rightIndex: number | null;
  matchedBy: KdocMatchSource;
  similarityScore?: number;
  moved: boolean;
}

function alignSequence(
  left: readonly JSONContent[],
  right: readonly JSONContent[],
  options: ResolvedOptions,
  extraMatcher?: (
    unmatchedLeft: readonly AlignmentInputItem[],
    unmatchedRight: readonly AlignmentInputItem[],
  ) => AlignedPair[],
): TimelineSlot[] {
  const toItems = (nodes: readonly JSONContent[]): AlignmentInputItem[] =>
    nodes.map((node, index) => ({
      node,
      index,
      explicitId: extractBlockId(node),
      type: typeof node.type === "string" ? node.type : "unknown",
    }));

  const leftItems = toItems(left);
  const rightItems = toItems(right);

  // Stage 1: exact ID matching (disambiguating rare duplicate IDs cleanly).
  const rightById = new Map<string, number[]>();
  for (const item of rightItems) {
    if (!item.explicitId) continue;
    const list = rightById.get(item.explicitId) ?? [];
    list.push(item.index);
    rightById.set(item.explicitId, list);
  }

  const stage1Pairs: AlignedPair[] = [];
  const usedLeft = new Set<number>();
  const usedRight = new Set<number>();

  for (const lItem of leftItems) {
    if (!lItem.explicitId) continue;
    const candidates = rightById.get(lItem.explicitId);
    if (!candidates || candidates.length === 0) continue;
    const rIdx = candidates.find((idx) => !usedRight.has(idx));
    if (rIdx === undefined) continue;
    stage1Pairs.push({
      leftIndex: lItem.index,
      rightIndex: rIdx,
      matchedBy: "id",
    });
    usedLeft.add(lItem.index);
    usedRight.add(rIdx);
  }

  // Keyless identical nodes (or positional fallback when similarity matching is off).
  const keylessLeft = leftItems.filter(
    (item) => !item.explicitId && !usedLeft.has(item.index),
  );
  const keylessRight = rightItems.filter(
    (item) => !item.explicitId && !usedRight.has(item.index),
  );
  if (keylessLeft.length > 0 && keylessRight.length > 0) {
    for (const pair of assignFallbackMatchesWithoutIds(
      keylessLeft,
      keylessRight,
      options.enableSimilarityMatch,
    )) {
      stage1Pairs.push(pair);
      usedLeft.add(pair.leftIndex);
      usedRight.add(pair.rightIndex);
    }
  }

  // Optional domain-specific stage (e.g. tab label exact match before similarity).
  if (extraMatcher) {
    const remLeft = leftItems.filter((item) => !usedLeft.has(item.index));
    const remRight = rightItems.filter((item) => !usedRight.has(item.index));
    for (const pair of extraMatcher(remLeft, remRight)) {
      if (!usedLeft.has(pair.leftIndex) && !usedRight.has(pair.rightIndex)) {
        stage1Pairs.push(pair);
        usedLeft.add(pair.leftIndex);
        usedRight.add(pair.rightIndex);
      }
    }
  }

  // Stage 1.5: exact canonical content anchoring (ignoring block IDs, split
  // adjacent identical-mark text runs, and default-equivalent attrs).
  // Run exact LCS inside each gap between Stage 1 skeleton anchors so
  // unchanged blocks anchor Stage 2 without pairing across Stage 1 anchors
  // (e.g. a deleted divider before an anchor and an added divider after it).
  if (options.enableSimilarityMatch) {
    const runExactLcs = (
      gapLeft: readonly AlignmentInputItem[],
      gapRight: readonly AlignmentInputItem[],
    ) => {
      if (gapLeft.length === 0 || gapRight.length === 0) return;
      const gLeftSig = gapLeft.map((item) =>
        canonicalStableWithoutId(item.node),
      );
      const gRightSig = gapRight.map((item) =>
        canonicalStableWithoutId(item.node),
      );
      if (gapLeft.length * gapRight.length <= 250000) {
        const cols = gapRight.length + 1;
        const dp = new Int32Array((gapLeft.length + 1) * cols);
        for (let i = gapLeft.length - 1; i >= 0; i -= 1) {
          const row = i * cols;
          const nextRow = (i + 1) * cols;
          for (let j = gapRight.length - 1; j >= 0; j -= 1) {
            dp[row + j] =
              gLeftSig[i] === gRightSig[j]
                ? dp[nextRow + j + 1] + 1
                : Math.max(dp[nextRow + j], dp[row + j + 1]);
          }
        }
        let i = 0;
        let j = 0;
        while (i < gapLeft.length && j < gapRight.length) {
          if (gLeftSig[i] === gRightSig[j]) {
            stage1Pairs.push({
              leftIndex: gapLeft[i].index,
              rightIndex: gapRight[j].index,
              matchedBy: "similarity",
              similarityScore: 1,
            });
            usedLeft.add(gapLeft[i].index);
            usedRight.add(gapRight[j].index);
            i += 1;
            j += 1;
          } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
            i += 1;
          } else {
            j += 1;
          }
        }
        return;
      }
      const rightBuckets = new Map<string, number[]>();
      for (let j = 0; j < gapRight.length; j += 1) {
        const list = rightBuckets.get(gRightSig[j]) ?? [];
        list.push(gapRight[j].index);
        rightBuckets.set(gRightSig[j], list);
      }
      const localUsedR = new Set<number>();
      const candidates: AlignedPair[] = [];
      for (let i = 0; i < gapLeft.length; i += 1) {
        const bucket = rightBuckets.get(gLeftSig[i]);
        if (!bucket || bucket.length === 0) continue;
        const rIdx = bucket.find((idx) => !localUsedR.has(idx));
        if (rIdx === undefined) continue;
        localUsedR.add(rIdx);
        candidates.push({
          leftIndex: gapLeft[i].index,
          rightIndex: rIdx,
          matchedBy: "similarity",
          similarityScore: 1,
        });
      }
      for (const p of lcsIncreasingPairs(candidates)) {
        stage1Pairs.push(p);
        usedLeft.add(p.leftIndex);
        usedRight.add(p.rightIndex);
      }
    };

    const preSkeleton = lcsIncreasingPairs(stage1Pairs);
    const gapAnchors = [
      ...preSkeleton,
      {
        leftIndex: left.length,
        rightIndex: right.length,
        matchedBy: "id" as const,
      },
    ];
    let prevL = -1;
    let prevR = -1;
    for (const anchor of gapAnchors) {
      const gapLeft: AlignmentInputItem[] = [];
      const gapRight: AlignmentInputItem[] = [];
      for (let li = prevL + 1; li < anchor.leftIndex; li += 1) {
        if (!usedLeft.has(li)) gapLeft.push(leftItems[li]);
      }
      for (let ri = prevR + 1; ri < anchor.rightIndex; ri += 1) {
        if (!usedRight.has(ri)) gapRight.push(rightItems[ri]);
      }
      runExactLcs(gapLeft, gapRight);
      prevL = anchor.leftIndex;
      prevR = anchor.rightIndex;
    }

    const remLeft = leftItems.filter((item) => !usedLeft.has(item.index));
    const remRight = rightItems.filter((item) => !usedRight.has(item.index));
    if (remLeft.length > 0 && remRight.length > 0) {
      const leftSig = remLeft.map((item) =>
        canonicalStableWithoutId(item.node),
      );
      const rightSig = remRight.map((item) =>
        canonicalStableWithoutId(item.node),
      );

      // Pair any remaining exact canonical matches (moved unchanged blocks with new IDs).
      // Skip dividers and empty paragraphs so deleting one in one section and inserting
      // another elsewhere stays removed + added instead of pairing as moved.
      const isNonMovableExact = (item: AlignmentInputItem): boolean =>
        item.type === "divider" ||
        item.type === "horizontalRule" ||
        (item.type === "paragraph" &&
          nodeReadableText(item.node).trim() === "");
      const movedRightBuckets = new Map<string, number[]>();
      for (let j = 0; j < remRight.length; j += 1) {
        const rItem = remRight[j];
        if (usedRight.has(rItem.index) || isNonMovableExact(rItem)) continue;
        const list = movedRightBuckets.get(rightSig[j]) ?? [];
        list.push(rItem.index);
        movedRightBuckets.set(rightSig[j], list);
      }
      for (let i = 0; i < remLeft.length; i += 1) {
        const lItem = remLeft[i];
        if (usedLeft.has(lItem.index) || isNonMovableExact(lItem)) continue;
        const bucket = movedRightBuckets.get(leftSig[i]);
        if (!bucket || bucket.length === 0) continue;
        const rIdx = bucket.find((idx) => !usedRight.has(idx));
        if (rIdx === undefined) continue;
        stage1Pairs.push({
          leftIndex: lItem.index,
          rightIndex: rIdx,
          matchedBy: "similarity",
          similarityScore: 1,
        });
        usedLeft.add(lItem.index);
        usedRight.add(rIdx);
      }
    }
  }

  // Stage 2: local-window bigram Dice similarity matching for unmatched blocks.
  const stage2Pairs: AlignedPair[] = [];
  if (options.enableSimilarityMatch) {
    const stage1Skeleton = lcsIncreasingPairs(stage1Pairs);
    const unmatchedLeft = leftItems.filter((item) => !usedLeft.has(item.index));
    const unmatchedRight = rightItems.filter(
      (item) => !usedRight.has(item.index),
    );

    if (unmatchedLeft.length > 0 && unmatchedRight.length > 0) {
      const leftTexts = new Map<number, string>();
      const rightTexts = new Map<number, string>();
      for (const item of unmatchedLeft) {
        leftTexts.set(item.index, nodeReadableText(item.node));
      }
      for (const item of unmatchedRight) {
        rightTexts.set(item.index, nodeReadableText(item.node));
      }
      // Pre-normalize and pre-tokenize each candidate text once. Stage 2 used
      // to rebuild the left bigram map for every (left, right) pair.
      const leftProfiles = new Map<number, TextBigramProfile>();
      const rightProfiles = new Map<number, TextBigramProfile>();
      for (const item of unmatchedLeft) {
        leftProfiles.set(
          item.index,
          buildTextBigramProfile(
            (leftTexts.get(item.index) ?? "").replace(/\s+/g, " ").trim(),
          ),
        );
      }
      for (const item of unmatchedRight) {
        rightProfiles.set(
          item.index,
          buildTextBigramProfile(
            (rightTexts.get(item.index) ?? "").replace(/\s+/g, " ").trim(),
          ),
        );
      }
      // unmatchedRight preserves ascending block-index order; binary search
      // restricts each left block to its similarity window instead of
      // scanning every unmatched right block.
      const rightIndexes = unmatchedRight.map((item) => item.index);
      const lowerBound = (value: number) => {
        let lo = 0;
        let hi = rightIndexes.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (rightIndexes[mid] < value) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };

      const projectExpectedRightIndex = (lIdx: number): number => {
        if (stage1Skeleton.length === 0) {
          if (left.length <= 1 || right.length <= 1) return lIdx;
          return (lIdx / Math.max(1, left.length - 1)) * (right.length - 1);
        }
        let prevL = -1;
        let prevR = -1;
        let nextL = left.length;
        let nextR = right.length;
        // Skeleton is ascending by leftIndex; binary search the neighbours.
        let lo = 0;
        let hi = stage1Skeleton.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (stage1Skeleton[mid].leftIndex < lIdx) lo = mid + 1;
          else hi = mid;
        }
        if (lo > 0) {
          prevL = stage1Skeleton[lo - 1].leftIndex;
          prevR = stage1Skeleton[lo - 1].rightIndex;
        }
        if (lo < stage1Skeleton.length) {
          nextL = stage1Skeleton[lo].leftIndex;
          nextR = stage1Skeleton[lo].rightIndex;
        }
        const spanL = Math.max(1, nextL - prevL);
        const spanR = Math.max(1, nextR - prevR);
        return prevR + ((lIdx - prevL) / spanL) * spanR;
      };

      const candidates: Array<{
        leftIndex: number;
        rightIndex: number;
        score: number;
        dist: number;
      }> = [];

      for (const lItem of unmatchedLeft) {
        const lProfile = leftProfiles.get(lItem.index);
        if (!lProfile || !lProfile.normalizedText.trim()) continue;
        const expectedR = projectExpectedRightIndex(lItem.index);
        const window = options.similarityWindow;
        const start = lowerBound(expectedR - window);
        for (let k = start; k < rightIndexes.length; k += 1) {
          const rItem = unmatchedRight[k];
          const dist = Math.abs(rItem.index - expectedR);
          if (dist > window) break;
          if (!areBlockTypesCompatible(lItem.type, rItem.type)) continue;
          const rProfile = rightProfiles.get(rItem.index);
          if (!rProfile || !rProfile.normalizedText.trim()) continue;
          const score = bigramDiceProfiles(lProfile, rProfile);
          if (score >= options.similarityThreshold) {
            candidates.push({
              leftIndex: lItem.index,
              rightIndex: rItem.index,
              score,
              dist,
            });
          }
        }
      }

      candidates.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.dist !== b.dist) return a.dist - b.dist;
        if (a.leftIndex !== b.leftIndex) return a.leftIndex - b.leftIndex;
        return a.rightIndex - b.rightIndex;
      });

      for (const candidate of candidates) {
        if (
          usedLeft.has(candidate.leftIndex) ||
          usedRight.has(candidate.rightIndex)
        ) {
          continue;
        }
        usedLeft.add(candidate.leftIndex);
        usedRight.add(candidate.rightIndex);
        stage2Pairs.push({
          leftIndex: candidate.leftIndex,
          rightIndex: candidate.rightIndex,
          matchedBy: "similarity",
          similarityScore: Number(candidate.score.toFixed(4)),
        });
      }
    }
  }

  const allMatched = [...stage1Pairs, ...stage2Pairs];
  const skeleton = lcsIncreasingPairs(allMatched);
  const skeletonRightSet = new Set(skeleton.map((p) => p.rightIndex));
  const rightMatchedMap = new Map<number, AlignedPair>(
    allMatched.map((p) => [p.rightIndex, p]),
  );

  // Order-preserving merge: interleave gaps between LCS skeleton anchors so removed
  // blocks stay in-place in their original section and moved blocks appear at target.
  const slots: TimelineSlot[] = [];
  const anchors: AlignedPair[] = [
    ...skeleton,
    { leftIndex: left.length, rightIndex: right.length, matchedBy: "id" },
  ];

  let prevL = -1;
  let prevR = -1;
  for (const anchor of anchors) {
    for (let li = prevL + 1; li < anchor.leftIndex; li += 1) {
      if (!usedLeft.has(li)) {
        slots.push({
          kind: "removed",
          leftIndex: li,
          rightIndex: null,
          matchedBy: "left_only",
          moved: false,
        });
      }
    }
    for (let ri = prevR + 1; ri < anchor.rightIndex; ri += 1) {
      const matched = rightMatchedMap.get(ri);
      if (matched && !skeletonRightSet.has(ri)) {
        slots.push({
          kind: "matched",
          leftIndex: matched.leftIndex,
          rightIndex: matched.rightIndex,
          matchedBy: matched.matchedBy,
          similarityScore: matched.similarityScore,
          moved: true,
        });
      } else if (!matched) {
        slots.push({
          kind: "added",
          leftIndex: null,
          rightIndex: ri,
          matchedBy: "right_only",
          moved: false,
        });
      }
    }
    if (anchor.leftIndex < left.length && anchor.rightIndex < right.length) {
      slots.push({
        kind: "matched",
        leftIndex: anchor.leftIndex,
        rightIndex: anchor.rightIndex,
        matchedBy: anchor.matchedBy,
        similarityScore: anchor.similarityScore,
        moved: false,
      });
    }
    prevL = anchor.leftIndex;
    prevR = anchor.rightIndex;
  }

  return slots;
}

/* ------------------------------------------------------------------ marks */

interface MarkCoverage {
  toggleTypes: Set<string>;
  links: string[];
  docLinks: string[];
  highlights: string[];
  textColors: string[];
  fontSizes: number[];
}

function collectMarkCoverage(runs: readonly KdocInlineRun[]): MarkCoverage {
  const coverage: MarkCoverage = {
    toggleTypes: new Set<string>(),
    links: [],
    docLinks: [],
    highlights: [],
    textColors: [],
    fontSizes: [],
  };
  for (const run of runs) {
    if (run.kind !== "text") continue;
    for (const mark of run.marks) {
      if (MARK_LABELS[mark.type]) {
        coverage.toggleTypes.add(mark.type);
      } else if (mark.type === "link") {
        const href =
          typeof mark.attrs?.href === "string" ? mark.attrs.href : "";
        if (href && !coverage.links.includes(href)) {
          coverage.links.push(href);
        }
      } else if (mark.type === "documentLink") {
        const docId =
          typeof mark.attrs?.documentId === "string"
            ? mark.attrs.documentId
            : "";
        const blkId =
          typeof mark.attrs?.blockId === "string" && mark.attrs.blockId
            ? `#${mark.attrs.blockId}`
            : "";
        const target = `${docId}${blkId}`;
        if (target && !coverage.docLinks.includes(target)) {
          coverage.docLinks.push(target);
        }
      } else if (mark.type === "highlight") {
        const color =
          typeof mark.attrs?.color === "string" ? mark.attrs.color : "默认黄色";
        const opacity =
          typeof mark.attrs?.opacity === "number" && mark.attrs.opacity !== 100
            ? ` (${mark.attrs.opacity}%)`
            : "";
        const desc = `${color}${opacity}`;
        if (!coverage.highlights.includes(desc)) {
          coverage.highlights.push(desc);
        }
      } else if (mark.type === "textStyle") {
        if (typeof mark.attrs?.color === "string") {
          const color = mark.attrs.color;
          if (!coverage.textColors.includes(color)) {
            coverage.textColors.push(color);
          }
        }
        if (typeof mark.attrs?.fontSize === "number") {
          const fontSize = mark.attrs.fontSize;
          if (!coverage.fontSizes.includes(fontSize)) {
            coverage.fontSizes.push(fontSize);
          }
        }
      }
    }
  }
  return coverage;
}

function markSetSignature(runs: readonly KdocInlineRun[]): string {
  return runs
    .map((run) => {
      if (run.kind !== "text") return `${run.kind}:${run.text}`;
      return `${run.text}[${canonicalMarkKey(run.marks)}]`;
    })
    .join("|");
}

function markCategorySignature(
  runs: readonly KdocInlineRun[],
  transformMark: (mark: KdocInlineMarkSummary) => KdocInlineMarkSummary | null,
): string {
  const parts: Array<{ kind: string; text: string; key: string }> = [];
  for (const run of runs) {
    if (run.kind !== "text") {
      parts.push({ kind: run.kind, text: run.text, key: "" });
      continue;
    }
    const filtered: KdocInlineMarkSummary[] = [];
    for (const mark of run.marks) {
      const mapped = transformMark(mark);
      if (mapped) filtered.push(mapped);
    }
    const key = canonicalMarkKey(filtered);
    const prev = parts[parts.length - 1];
    if (prev && prev.kind === "text" && prev.key === key) {
      prev.text += run.text;
    } else {
      parts.push({ kind: "text", text: run.text, key });
    }
  }
  return parts.map((p) => `${p.kind}:${p.text}[${p.key}]`).join("|");
}

function describeMarkChanges(
  leftRuns: readonly KdocInlineRun[],
  rightRuns: readonly KdocInlineRun[],
): KdocSemanticBadge[] {
  if (markSetSignature(leftRuns) === markSetSignature(rightRuns)) {
    return [];
  }
  const leftCov = collectMarkCoverage(leftRuns);
  const rightCov = collectMarkCoverage(rightRuns);
  const badges: KdocSemanticBadge[] = [];

  const styleDeltas: string[] = [];
  for (const type of Object.keys(MARK_LABELS)) {
    const inLeft = leftCov.toggleTypes.has(type);
    const inRight = rightCov.toggleTypes.has(type);
    if (!inLeft && inRight) styleDeltas.push(`+${MARK_LABELS[type]}`);
    else if (inLeft && !inRight) styleDeltas.push(`-${MARK_LABELS[type]}`);
  }
  if (styleDeltas.length > 0) {
    badges.push({
      category: "format",
      label: `样式：${styleDeltas.join(", ")}`,
    });
  }

  if (stable(leftCov.links) !== stable(rightCov.links)) {
    const before = leftCov.links.join(", ") || "无";
    const after = rightCov.links.join(", ") || "无";
    badges.push({
      category: "link",
      label: `链接：${before} → ${after}`,
      before,
      after,
    });
  }

  if (stable(leftCov.docLinks) !== stable(rightCov.docLinks)) {
    const before = leftCov.docLinks.join(", ") || "无";
    const after = rightCov.docLinks.join(", ") || "无";
    badges.push({
      category: "link",
      label: `文档链接：${before} → ${after}`,
      before,
      after,
    });
  }

  if (
    stable(leftCov.highlights.map((h) => h.toUpperCase())) !==
    stable(rightCov.highlights.map((h) => h.toUpperCase()))
  ) {
    const before = leftCov.highlights.join(", ") || "无";
    const after = rightCov.highlights.join(", ") || "无";
    badges.push({
      category: "format",
      label: `高亮：${before} → ${after}`,
      before,
      after,
    });
  }

  if (
    stable(leftCov.textColors.map((c) => c.toUpperCase())) !==
    stable(rightCov.textColors.map((c) => c.toUpperCase()))
  ) {
    const before = leftCov.textColors.join(", ") || "默认";
    const after = rightCov.textColors.join(", ") || "默认";
    badges.push({
      category: "format",
      label: `文字颜色：${before} → ${after}`,
      before,
      after,
    });
  }

  if (stable(leftCov.fontSizes) !== stable(rightCov.fontSizes)) {
    const before = leftCov.fontSizes.map((s) => `${s}px`).join(", ") || "默认";
    const after = rightCov.fontSizes.map((s) => `${s}px`).join(", ") || "默认";
    badges.push({
      category: "format",
      label: `字号：${before} → ${after}`,
      before,
      after,
    });
  }

  if (
    badges.length === 0 &&
    runsToPlainText(leftRuns) === runsToPlainText(rightRuns)
  ) {
    const changedNames: string[] = [];
    for (const [type, label] of Object.entries(MARK_LABELS)) {
      const fn = (m: KdocInlineMarkSummary) => (m.type === type ? m : null);
      if (
        markCategorySignature(leftRuns, fn) !==
        markCategorySignature(rightRuns, fn)
      ) {
        changedNames.push(label);
      }
    }
    const categoryChecks: Array<{
      label: string;
      transform: (m: KdocInlineMarkSummary) => KdocInlineMarkSummary | null;
    }> = [
      {
        label: "文字颜色",
        transform: (m) =>
          m.type === "textStyle" && typeof m.attrs?.color === "string"
            ? { type: "textStyle", attrs: { color: m.attrs.color } }
            : null,
      },
      {
        label: "字号",
        transform: (m) =>
          m.type === "textStyle" && typeof m.attrs?.fontSize === "number"
            ? { type: "textStyle", attrs: { fontSize: m.attrs.fontSize } }
            : null,
      },
      {
        label: "高亮",
        transform: (m) => (m.type === "highlight" ? m : null),
      },
      {
        label: "链接",
        transform: (m) => (m.type === "link" ? m : null),
      },
      {
        label: "文档链接",
        transform: (m) => (m.type === "documentLink" ? m : null),
      },
    ];
    for (const check of categoryChecks) {
      if (
        markCategorySignature(leftRuns, check.transform) !==
        markCategorySignature(rightRuns, check.transform)
      ) {
        changedNames.push(check.label);
      }
    }
    badges.push({
      category: "format",
      label:
        changedNames.length > 0
          ? `样式范围已调整（${changedNames.join("、")}）`
          : "样式范围已调整",
    });
  }

  return badges;
}

interface RichMarkSpan {
  start: number;
  end: number;
  marks: KdocInlineMarkSummary[];
  markKey: string;
}

interface RichTextSegment {
  text: string;
  spans: RichMarkSpan[];
}

type RichDiffToken =
  | {
      kind: "text";
      key: string;
      text: string;
      segIdx: number;
      start: number;
      end: number;
    }
  | {
      kind: "hardBreak" | "mention" | "inlineMath";
      key: string;
      text: string;
      userId?: string;
      latex?: string;
    };

function buildRichTokenStream(runs: readonly KdocInlineRun[]): {
  tokens: RichDiffToken[];
  segments: RichTextSegment[];
} {
  const tokens: RichDiffToken[] = [];
  const segments: RichTextSegment[] = [];

  let i = 0;
  while (i < runs.length) {
    const run = runs[i]!;
    if (run.kind !== "text") {
      if (run.kind === "hardBreak") {
        tokens.push({
          kind: "hardBreak",
          key: "\uE000br",
          text: "\n",
        });
      } else if (run.kind === "mention") {
        const uid = run.userId ?? "";
        tokens.push({
          kind: "mention",
          key: `\uE001mention:${uid}`,
          text: run.text,
          userId: uid,
        });
      } else {
        const latex = run.latex ?? "";
        tokens.push({
          kind: "inlineMath",
          key: `\uE002math:${latex}`,
          text: run.text,
          latex,
        });
      }
      i += 1;
      continue;
    }

    const spans: RichMarkSpan[] = [];
    let fullText = "";
    while (i < runs.length && runs[i]!.kind === "text") {
      const tr = runs[i]!;
      if (tr.text.length > 0) {
        const start = fullText.length;
        fullText += tr.text;
        spans.push({
          start,
          end: fullText.length,
          marks: tr.marks,
          markKey: canonicalMarkKey(tr.marks),
        });
      }
      i += 1;
    }
    if (!fullText) continue;

    const segIdx = segments.length;
    segments.push({ text: fullText, spans });
    let offset = 0;
    for (const tok of tokenizeForDiff(fullText)) {
      const start = offset;
      const end = offset + tok.length;
      offset = end;
      tokens.push({
        kind: "text",
        key: `t:${tok}`,
        text: tok,
        segIdx,
        start,
        end,
      });
    }
  }

  return { tokens, segments };
}

function sliceRichMarkSpans(
  spans: readonly RichMarkSpan[],
  start: number,
  end: number,
): Array<{
  start: number;
  end: number;
  marks: KdocInlineMarkSummary[];
  markKey: string;
}> {
  const out: Array<{
    start: number;
    end: number;
    marks: KdocInlineMarkSummary[];
    markKey: string;
  }> = [];
  for (const s of spans) {
    if (s.end <= start) continue;
    if (s.start >= end) break;
    out.push({
      start: Math.max(s.start, start) - start,
      end: Math.min(s.end, end) - start,
      marks: s.marks,
      markKey: s.markKey,
    });
  }
  return out;
}

function pushRichOp(out: KdocRichInlineOp[], op: KdocRichInlineOp): void {
  if (op.nodeKind === "text" && op.text.length === 0) return;
  const prev = out[out.length - 1];
  if (
    prev &&
    prev.kind === op.kind &&
    prev.nodeKind === "text" &&
    op.nodeKind === "text"
  ) {
    if (op.kind === "format_changed" && prev.kind === "format_changed") {
      if (
        canonicalMarkKey(prev.leftMarks) === canonicalMarkKey(op.leftMarks) &&
        canonicalMarkKey(prev.rightMarks) === canonicalMarkKey(op.rightMarks)
      ) {
        prev.text += op.text;
        return;
      }
    } else if (prev.kind !== "format_changed" && op.kind !== "format_changed") {
      if (canonicalMarkKey(prev.marks) === canonicalMarkKey(op.marks)) {
        prev.text += op.text;
        return;
      }
    }
  }
  out.push(op);
}

function computeRichInlineDiff(
  leftRuns: readonly KdocInlineRun[],
  rightRuns: readonly KdocInlineRun[],
): KdocRichInlineOp[] {
  const leftStream = buildRichTokenStream(leftRuns);
  const rightStream = buildRichTokenStream(rightRuns);
  const a = leftStream.tokens;
  const b = rightStream.tokens;

  const out: KdocRichInlineOp[] = [];
  const emitSingle = (
    kind: "removed" | "added",
    tok: RichDiffToken,
    segments: readonly RichTextSegment[],
  ) => {
    if (tok.kind !== "text") {
      pushRichOp(out, {
        kind,
        nodeKind: tok.kind,
        text: tok.text,
        marks: [],
        ...(tok.userId !== undefined ? { userId: tok.userId } : {}),
        ...(tok.latex !== undefined ? { latex: tok.latex } : {}),
      });
      return;
    }
    const seg = segments[tok.segIdx]!;
    for (const s of sliceRichMarkSpans(seg.spans, tok.start, tok.end)) {
      pushRichOp(out, {
        kind,
        nodeKind: "text",
        text: seg.text.slice(tok.start + s.start, tok.start + s.end),
        marks: s.marks,
      });
    }
  };

  const emitMatched = (lTok: RichDiffToken, rTok: RichDiffToken) => {
    if (rTok.kind !== "text") {
      pushRichOp(out, {
        kind: "same",
        nodeKind: rTok.kind,
        text: rTok.text,
        marks: [],
        ...(rTok.userId !== undefined ? { userId: rTok.userId } : {}),
        ...(rTok.latex !== undefined ? { latex: rTok.latex } : {}),
      });
      return;
    }
    if (lTok.kind !== "text") return;
    const lSeg = leftStream.segments[lTok.segIdx]!;
    const rSeg = rightStream.segments[rTok.segIdx]!;
    const lSlices = sliceRichMarkSpans(lSeg.spans, lTok.start, lTok.end);
    const rSlices = sliceRichMarkSpans(rSeg.spans, rTok.start, rTok.end);
    const len = lTok.end - lTok.start;
    let li = 0;
    let ri = 0;
    let pos = 0;
    while (pos < len) {
      while (li < lSlices.length && lSlices[li]!.end <= pos) li += 1;
      while (ri < rSlices.length && rSlices[ri]!.end <= pos) ri += 1;
      const ls = lSlices[li];
      const rs = rSlices[ri];
      const nextEnd = Math.min(len, ls ? ls.end : len, rs ? rs.end : len);
      if (nextEnd <= pos) break;
      const text = rSeg.text.slice(rTok.start + pos, rTok.start + nextEnd);
      const lMarks = ls ? ls.marks : [];
      const rMarks = rs ? rs.marks : [];
      const lKey = ls ? ls.markKey : "";
      const rKey = rs ? rs.markKey : "";
      if (lKey === rKey) {
        pushRichOp(out, {
          kind: "same",
          nodeKind: "text",
          text,
          marks: rMarks,
        });
      } else {
        const formatSummary =
          describeMarkChanges(
            [{ kind: "text", text: "x", marks: lMarks }],
            [{ kind: "text", text: "x", marks: rMarks }],
          )
            .map((badge) => badge.label)
            .join("；") || "样式已调整";
        pushRichOp(out, {
          kind: "format_changed",
          nodeKind: "text",
          text,
          leftMarks: lMarks,
          rightMarks: rMarks,
          formatSummary,
        });
      }
      pos = nextEnd;
    }
  };

  let prefix = 0;
  while (
    prefix < a.length &&
    prefix < b.length &&
    a[prefix]!.key === b[prefix]!.key
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix]!.key === b[b.length - 1 - suffix]!.key
  ) {
    suffix += 1;
  }

  for (let i = 0; i < prefix; i += 1) {
    emitMatched(a[i]!, b[i]!);
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  if (midA.length * midB.length > 250000) {
    for (const tok of midA) emitSingle("removed", tok, leftStream.segments);
    for (const tok of midB) emitSingle("added", tok, rightStream.segments);
  } else if (midA.length > 0 || midB.length > 0) {
    const cols = midB.length + 1;
    const dp = new Int32Array((midA.length + 1) * cols);
    for (let i = midA.length - 1; i >= 0; i -= 1) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      for (let j = midB.length - 1; j >= 0; j -= 1) {
        dp[rowOffset + j] =
          midA[i]!.key === midB[j]!.key
            ? dp[nextRowOffset + j + 1]! + 1
            : Math.max(dp[nextRowOffset + j]!, dp[rowOffset + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length && j < midB.length) {
      if (midA[i]!.key === midB[j]!.key) {
        emitMatched(midA[i]!, midB[j]!);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + j + 1]!) {
        emitSingle("removed", midA[i]!, leftStream.segments);
        i += 1;
      } else {
        emitSingle("added", midB[j]!, rightStream.segments);
        j += 1;
      }
    }
    while (i < midA.length) {
      emitSingle("removed", midA[i]!, leftStream.segments);
      i += 1;
    }
    while (j < midB.length) {
      emitSingle("added", midB[j]!, rightStream.segments);
      j += 1;
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    emitMatched(a[a.length - suffix + s]!, b[b.length - suffix + s]!);
  }

  return out;
}

function paragraphHasRichInline(node: JSONContent | undefined): boolean {
  const children = node?.content;
  if (!children || children.length === 0) return false;
  for (const child of children) {
    if (child.type !== "text") return true;
    if (Array.isArray(child.marks) && child.marks.length > 0) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ table */

function formatBorderSummary(
  attrs: Record<string, unknown> | undefined,
): string | null {
  if (!attrs || typeof attrs.borderStyle !== "string") return null;
  if (attrs.borderStyle === "none") return "无边框";
  const width =
    typeof attrs.borderWidth === "number" ? `${attrs.borderWidth}px ` : "1px ";
  const style = BORDER_STYLE_LABELS[attrs.borderStyle] ?? attrs.borderStyle;
  const color =
    typeof attrs.borderColor === "string" ? ` ${attrs.borderColor}` : "";
  const opacity =
    typeof attrs.borderOpacity === "number" && attrs.borderOpacity !== 100
      ? ` (${attrs.borderOpacity}%)`
      : "";
  return `${width}${style}${color}${opacity}`.trim();
}

function formatCellBgSummary(
  attrs: Record<string, unknown> | undefined,
): string | null {
  if (!attrs || typeof attrs.backgroundColor !== "string") return null;
  const opacity =
    typeof attrs.backgroundOpacity === "number" &&
    attrs.backgroundOpacity !== 100
      ? ` (${attrs.backgroundOpacity}%)`
      : "";
  return `${attrs.backgroundColor}${opacity}`;
}

function normalizeTableCell(cell: JSONContent): KdocTableCellInfo {
  const attrs = (cell.attrs ?? {}) as Record<string, unknown>;
  const content = cell.content ?? [];
  const plainText = content.map(nodeReadableText).join("\n").trim();
  const colspan =
    typeof attrs.colspan === "number" &&
    Number.isInteger(attrs.colspan) &&
    attrs.colspan >= 1
      ? attrs.colspan
      : 1;
  const rowspan =
    typeof attrs.rowspan === "number" &&
    Number.isInteger(attrs.rowspan) &&
    attrs.rowspan >= 1
      ? attrs.rowspan
      : 1;
  return {
    type: cell.type === "tableHeader" ? "tableHeader" : "tableCell",
    colspan,
    rowspan,
    ...(Array.isArray(attrs.colwidth)
      ? { colwidth: attrs.colwidth as number[] }
      : {}),
    ...(typeof attrs.backgroundColor === "string"
      ? { backgroundColor: attrs.backgroundColor }
      : {}),
    ...(typeof attrs.backgroundOpacity === "number"
      ? { backgroundOpacity: attrs.backgroundOpacity }
      : {}),
    ...(typeof attrs.borderStyle === "string"
      ? { borderStyle: attrs.borderStyle }
      : {}),
    ...(typeof attrs.borderWidth === "number"
      ? { borderWidth: attrs.borderWidth }
      : {}),
    ...(typeof attrs.borderColor === "string"
      ? { borderColor: attrs.borderColor }
      : {}),
    ...(typeof attrs.borderOpacity === "number"
      ? { borderOpacity: attrs.borderOpacity }
      : {}),
    plainText,
    content,
  };
}

function normalizeTableGrid(
  node: JSONContent | undefined,
): KdocTableCellInfo[][] {
  if (!node) return [];
  return (node.content ?? []).map((row) =>
    (row.content ?? []).map(normalizeTableCell),
  );
}

function collectCellAttrBadges(
  left: KdocTableCellInfo,
  right: KdocTableCellInfo,
): KdocSemanticBadge[] {
  const badges: KdocSemanticBadge[] = [];
  const leftBg = formatCellBgSummary(
    left as unknown as Record<string, unknown>,
  );
  const rightBg = formatCellBgSummary(
    right as unknown as Record<string, unknown>,
  );
  if ((leftBg ?? null)?.toUpperCase() !== (rightBg ?? null)?.toUpperCase()) {
    badges.push({
      category: "attribute",
      label: `底色：${leftBg ?? "无"} → ${rightBg ?? "无"}`,
      before: leftBg ?? "无",
      after: rightBg ?? "无",
    });
  }
  const leftBorder = formatBorderSummary(
    left as unknown as Record<string, unknown>,
  );
  const rightBorder = formatBorderSummary(
    right as unknown as Record<string, unknown>,
  );
  if (
    (leftBorder ?? null)?.toUpperCase() !== (rightBorder ?? null)?.toUpperCase()
  ) {
    badges.push({
      category: "attribute",
      label: `单元格边框：${leftBorder ?? "默认"} → ${rightBorder ?? "默认"}`,
      before: leftBorder ?? "默认",
      after: rightBorder ?? "默认",
    });
  }
  if (stable(left.colwidth ?? null) !== stable(right.colwidth ?? null)) {
    const before = left.colwidth ? `${left.colwidth.join("/")}px` : "自动";
    const after = right.colwidth ? `${right.colwidth.join("/")}px` : "自动";
    badges.push({
      category: "layout",
      label: `列宽：${before} → ${after}`,
      before,
      after,
    });
  }
  if (left.type !== right.type) {
    badges.push({
      category: "structure",
      label: `单元格类型：${left.type === "tableHeader" ? "表头" : "普通"} → ${right.type === "tableHeader" ? "表头" : "普通"}`,
    });
  }
  return badges;
}

function tableMergeSignature(grid: readonly KdocTableCellInfo[][]): string[] {
  const spans: string[] = [];
  grid.forEach((row, rIdx) => {
    row.forEach((cell, cIdx) => {
      if (cell.colspan > 1 || cell.rowspan > 1) {
        spans.push(`${rIdx}:${cIdx}:${cell.colspan}x${cell.rowspan}`);
      }
    });
  });
  return spans;
}

/** 计算每一行包含 `colspan` 与跨行 `rowspan` 占位的逻辑总列宽。 */
function logicalRowWidths(grid: readonly KdocTableCellInfo[][]): number[] {
  const activeRowSpans: number[] = [];
  return grid.map((row) => {
    let col = 0;
    let cellIdx = 0;
    while (cellIdx < row.length || (activeRowSpans[col] ?? 0) > 0) {
      const carried = activeRowSpans[col] ?? 0;
      if (carried > 0) {
        activeRowSpans[col] = carried - 1;
        col += 1;
        continue;
      }
      const cell = row[cellIdx]!;
      cellIdx += 1;
      const colspan = Math.max(1, cell.colspan);
      const rowspan = Math.max(1, cell.rowspan);
      for (let dc = 0; dc < colspan; dc += 1) {
        activeRowSpans[col + dc] = Math.max(
          activeRowSpans[col + dc] ?? 0,
          rowspan - 1,
        );
      }
      col += colspan;
    }
    return col;
  });
}

interface RowSimilarityProfile {
  /** Space-normalized joined cell text (same input as bigramDiceSimilarity). */
  normalizedText: string;
  cellTexts: readonly string[];
  allHeader: boolean;
  charCount: number;
  bigrams: Map<string, number> | null;
}

function buildRowProfile(
  row: readonly KdocTableCellInfo[],
): RowSimilarityProfile {
  const text = row.map((c) => c.plainText).join(" | ");
  const normalizedText = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(normalizedText);
  let bigrams: Map<string, number> | null = null;
  if (chars.length >= 2) {
    bigrams = new Map<string, number>();
    for (let i = 0; i < chars.length - 1; i += 1) {
      const gram = chars[i] + chars[i + 1];
      bigrams.set(gram, (bigrams.get(gram) ?? 0) + 1);
    }
  }
  return {
    normalizedText,
    cellTexts: row.map((c) => c.plainText),
    allHeader: row.every((c) => c.type === "tableHeader"),
    charCount: chars.length,
    bigrams,
  };
}

/** Same result as bigramDiceSimilarity, reusing precomputed bigram maps. */
function profileDiceSimilarity(
  left: RowSimilarityProfile,
  right: RowSimilarityProfile,
): number {
  return bigramDiceProfiles(left, right);
}

function rowSimilarity(
  leftRow: readonly KdocTableCellInfo[],
  rightRow: readonly KdocTableCellInfo[],
  leftRowNode?: JSONContent,
  rightRowNode?: JSONContent,
  leftProfile?: RowSimilarityProfile,
  rightProfile?: RowSimilarityProfile,
): number {
  const leftId = extractBlockId(leftRowNode);
  const rightId = extractBlockId(rightRowNode);
  if (leftId && rightId && leftId === rightId) return 1;

  const leftText = leftRow.map((c) => c.plainText).join(" | ");
  const rightText = rightRow.map((c) => c.plainText).join(" | ");
  if (leftText === rightText && leftText.length > 0) return 1;

  const lp = leftProfile ?? buildRowProfile(leftRow);
  const rp = rightProfile ?? buildRowProfile(rightRow);
  const textSim = profileDiceSimilarity(lp, rp);
  const maxLen = Math.max(leftRow.length, rightRow.length, 1);
  let exactCells = 0;
  const minLen = Math.min(leftRow.length, rightRow.length);
  for (let c = 0; c < minLen; c += 1) {
    if (leftRow[c].plainText === rightRow[c].plainText) {
      exactCells += 1;
    }
  }
  const cellRatio = exactCells / maxLen;
  const headerBonus = lp.allHeader === rp.allHeader ? 0.1 : -0.2;
  return Math.max(
    0,
    Math.min(1, textSim * 0.65 + cellRatio * 0.35 + headerBonus),
  );
}

interface AlignedRowPair {
  leftRowIndex: number | null;
  rightRowIndex: number | null;
}

/** Row-similarity matrix cells above this budget use the linear fallback. */
const MAX_TABLE_ROW_ALIGN_CELLS = 250_000;

function buildRowProfiles(
  grid: readonly KdocTableCellInfo[][],
): RowSimilarityProfile[] {
  return grid.map(buildRowProfile);
}

/**
 * Linear-time fallback for pathological tables (for example 1,000 x 1,000):
 * rows that share an explicit ID or identical text stay aligned by index,
 * additions/removals are appended instead of running the quadratic
 * weighted alignment.
 */
function alignTableRowsLinear(
  leftGrid: readonly KdocTableCellInfo[][],
  rightGrid: readonly KdocTableCellInfo[][],
  leftRowNodes: readonly JSONContent[],
  rightRowNodes: readonly JSONContent[],
  leftProfiles: readonly RowSimilarityProfile[],
  rightProfiles: readonly RowSimilarityProfile[],
): AlignedRowPair[] {
  const aligned: AlignedRowPair[] = [];
  const m = leftGrid.length;
  const n = rightGrid.length;
  const min = Math.min(m, n);
  for (let i = 0; i < min; i += 1) {
    const leftId = extractBlockId(leftRowNodes[i]);
    const rightId = extractBlockId(rightRowNodes[i]);
    const sameIdentity =
      (leftId && rightId && leftId === rightId) ||
      (leftProfiles[i].normalizedText.length > 0 &&
        leftProfiles[i].normalizedText === rightProfiles[i].normalizedText);
    if (sameIdentity) {
      aligned.push({ leftRowIndex: i, rightRowIndex: i });
    } else {
      aligned.push({ leftRowIndex: i, rightRowIndex: null });
      aligned.push({ leftRowIndex: null, rightRowIndex: i });
    }
  }
  for (let i = min; i < m; i += 1) {
    aligned.push({ leftRowIndex: i, rightRowIndex: null });
  }
  for (let j = min; j < n; j += 1) {
    aligned.push({ leftRowIndex: null, rightRowIndex: j });
  }
  return aligned;
}

function alignTableRows(
  leftGrid: readonly KdocTableCellInfo[][],
  rightGrid: readonly KdocTableCellInfo[][],
  leftRowNodes: readonly JSONContent[],
  rightRowNodes: readonly JSONContent[],
  precomputedLeftProfiles?: readonly RowSimilarityProfile[],
  precomputedRightProfiles?: readonly RowSimilarityProfile[],
): AlignedRowPair[] {
  const m = leftGrid.length;
  const n = rightGrid.length;
  const leftProfiles = precomputedLeftProfiles ?? buildRowProfiles(leftGrid);
  const rightProfiles = precomputedRightProfiles ?? buildRowProfiles(rightGrid);
  if (m * n > MAX_TABLE_ROW_ALIGN_CELLS) {
    return alignTableRowsLinear(
      leftGrid,
      rightGrid,
      leftRowNodes,
      rightRowNodes,
      leftProfiles,
      rightProfiles,
    );
  }
  const scores: number[][] = Array.from({ length: m }, () =>
    new Array<number>(n).fill(0),
  );
  for (let i = 0; i < m; i += 1) {
    for (let j = 0; j < n; j += 1) {
      scores[i][j] = rowSimilarity(
        leftGrid[i],
        rightGrid[j],
        leftRowNodes[i],
        rightRowNodes[j],
        leftProfiles[i],
        rightProfiles[j],
      );
    }
  }

  // Weighted sequence alignment maximizing total matched row similarity.
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      let best = Math.max(dp[i + 1][j], dp[i][j + 1]);
      if (scores[i][j] >= 0.35) {
        best = Math.max(best, scores[i][j] + dp[i + 1][j + 1]);
      }
      dp[i][j] = best;
    }
  }

  const aligned: AlignedRowPair[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (
      scores[i][j] >= 0.35 &&
      Math.abs(dp[i][j] - (scores[i][j] + dp[i + 1][j + 1])) < 1e-6
    ) {
      aligned.push({ leftRowIndex: i, rightRowIndex: j });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      aligned.push({ leftRowIndex: i, rightRowIndex: null });
      i += 1;
    } else {
      aligned.push({ leftRowIndex: null, rightRowIndex: j });
      j += 1;
    }
  }
  while (i < m) {
    aligned.push({ leftRowIndex: i, rightRowIndex: null });
    i += 1;
  }
  while (j < n) {
    aligned.push({ leftRowIndex: null, rightRowIndex: j });
    j += 1;
  }
  return aligned;
}

function alignTableColumns(
  leftGrid: readonly KdocTableCellInfo[][],
  rightGrid: readonly KdocTableCellInfo[][],
): KdocTableColumnInfo[] {
  const leftCols = Math.max(0, ...leftGrid.map((r) => r.length));
  const rightCols = Math.max(0, ...rightGrid.map((r) => r.length));
  if (leftCols === 0 && rightCols === 0) return [];

  const leftHeaderRow = leftGrid[0] ?? [];
  const rightHeaderRow = rightGrid[0] ?? [];
  const hasHeaders =
    leftHeaderRow.some((c) => c.type === "tableHeader") ||
    rightHeaderRow.some((c) => c.type === "tableHeader");

  const leftLabels = Array.from(
    { length: leftCols },
    (_, c) => leftHeaderRow[c]?.plainText ?? "",
  );
  const rightLabels = Array.from(
    { length: rightCols },
    (_, c) => rightHeaderRow[c]?.plainText ?? "",
  );

  // When both sides have header text, LCS aligns identical headers first,
  // then pairs remaining unmatched slots 1-to-1 inside gaps so header renames stay in-place.
  const canMatchByHeader =
    hasHeaders &&
    leftLabels.some((t) => t.length > 0) &&
    rightLabels.some((t) => t.length > 0);

  const exactMatches: Array<{ l: number; r: number }> = [];
  if (canMatchByHeader) {
    const dp: number[][] = Array.from({ length: leftCols + 1 }, () =>
      new Array<number>(rightCols + 1).fill(0),
    );
    for (let i = leftCols - 1; i >= 0; i -= 1) {
      for (let j = rightCols - 1; j >= 0; j -= 1) {
        const eq = leftLabels[i] !== "" && leftLabels[i] === rightLabels[j];
        dp[i][j] = eq
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < leftCols && j < rightCols) {
      if (leftLabels[i] !== "" && leftLabels[i] === rightLabels[j]) {
        exactMatches.push({ l: i, r: j });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i += 1;
      } else {
        j += 1;
      }
    }
  }

  const columns: KdocTableColumnInfo[] = [];
  const anchors = [...exactMatches, { l: leftCols, r: rightCols }];
  let prevL = -1;
  let prevR = -1;

  for (const anchor of anchors) {
    const gapL = anchor.l - prevL - 1;
    const gapR = anchor.r - prevR - 1;
    const pairedGap = Math.min(gapL, gapR);

    for (let k = 0; k < pairedGap; k += 1) {
      const li = prevL + 1 + k;
      const ri = prevR + 1 + k;
      columns.push({
        index: columns.length,
        status: "kept",
        leftIndex: li,
        rightIndex: ri,
        leftHeader: leftLabels[li],
        rightHeader: rightLabels[ri],
      });
    }
    for (let k = pairedGap; k < gapL; k += 1) {
      const li = prevL + 1 + k;
      columns.push({
        index: columns.length,
        status: "removed",
        leftIndex: li,
        rightIndex: null,
        leftHeader: leftLabels[li],
      });
    }
    for (let k = pairedGap; k < gapR; k += 1) {
      const ri = prevR + 1 + k;
      columns.push({
        index: columns.length,
        status: "added",
        leftIndex: null,
        rightIndex: ri,
        rightHeader: rightLabels[ri],
      });
    }

    if (anchor.l < leftCols && anchor.r < rightCols) {
      columns.push({
        index: columns.length,
        status: "kept",
        leftIndex: anchor.l,
        rightIndex: anchor.r,
        leftHeader: leftLabels[anchor.l],
        rightHeader: rightLabels[anchor.r],
      });
    }
    prevL = anchor.l;
    prevR = anchor.r;
  }

  return columns;
}

function buildTableRowSegments(
  rows: readonly KdocTableRowDiff[],
  threshold: number,
  contextRows: number,
): KdocTableRowSegment[] {
  if (rows.length === 0) return [];
  const segments: KdocTableRowSegment[] = [];
  let groupSeq = 0;
  let i = 0;

  while (i < rows.length) {
    if (rows[i].status !== "unchanged" || rows[i].isHeader) {
      segments.push({ kind: "row", row: rows[i] });
      i += 1;
      continue;
    }
    const start = i;
    while (
      i < rows.length &&
      rows[i].status === "unchanged" &&
      !rows[i].isHeader
    ) {
      i += 1;
    }
    const run = rows.slice(start, i);
    const keepHead = Math.min(contextRows, run.length);
    const keepTail = Math.min(contextRows, run.length - keepHead);
    const middleCount = run.length - keepHead - keepTail;

    if (run.length <= threshold || middleCount < 2) {
      for (const r of run) {
        segments.push({ kind: "row", row: r });
      }
      continue;
    }

    for (let k = 0; k < keepHead; k += 1) {
      segments.push({ kind: "row", row: run[k] });
    }
    groupSeq += 1;
    const groupId = `table-rows-fold-${groupSeq}`;
    const middleRows = run.slice(keepHead, run.length - keepTail);
    for (const r of middleRows) {
      r.collapsibleGroupId = groupId;
    }
    segments.push({
      kind: "collapsed_rows",
      id: groupId,
      count: middleRows.length,
      rows: middleRows,
    });
    for (let k = run.length - keepTail; k < run.length; k += 1) {
      segments.push({ kind: "row", row: run[k] });
    }
  }
  return segments;
}

interface HeadingNumberMaps {
  left: Map<string | KDocNode, string>;
  right: Map<string | KDocNode, string>;
}

function lookupHeadingNumber(
  map: Map<string | KDocNode, string> | undefined,
  node: JSONContent | undefined,
): string | undefined {
  if (!map || !node || node.type !== "heading") return undefined;
  const key =
    typeof node.id === "string" && node.id.length > 0
      ? node.id
      : (node as unknown as KDocNode);
  return map.get(key);
}

function buildTableDiffDetail(
  leftNode: JSONContent | undefined,
  rightNode: JSONContent | undefined,
  options: ResolvedOptions,
  headingNumbers?: HeadingNumberMaps,
): { detail: KdocTableDiffDetail; badges: KdocSemanticBadge[] } {
  const leftGrid = normalizeTableGrid(leftNode);
  const rightGrid = normalizeTableGrid(rightNode);
  const leftRowNodes = leftNode?.content ?? [];
  const rightRowNodes = rightNode?.content ?? [];
  // Build once here: the topology check and the final row alignment need the
  // same per-row text/bigram profiles, avoiding a duplicate O(rows^2) pass.
  let leftRowProfiles: RowSimilarityProfile[] | null = null;
  let rightRowProfiles: RowSimilarityProfile[] | null = null;
  const ensureRowProfiles = () => {
    leftRowProfiles ??= buildRowProfiles(leftGrid);
    rightRowProfiles ??= buildRowProfiles(rightGrid);
    return { left: leftRowProfiles!, right: rightRowProfiles! };
  };

  const badges: KdocSemanticBadge[] = [];
  const leftFrame = formatBorderSummary(
    leftNode?.attrs as Record<string, unknown> | undefined,
  );
  const rightFrame = formatBorderSummary(
    rightNode?.attrs as Record<string, unknown> | undefined,
  );
  if (leftNode && rightNode && leftFrame !== rightFrame) {
    badges.push({
      category: "attribute",
      label: `表格外框：${leftFrame ?? "默认"} → ${rightFrame ?? "默认"}`,
      before: leftFrame ?? "默认",
      after: rightFrame ?? "默认",
    });
  }

  // Detect merge-cell span changes or incompatible topology reorganization.
  let layoutRebuilt = false;
  let rebuiltReason: KdocTableDiffDetail["rebuiltReason"];
  if (leftNode && rightNode) {
    const leftSpans = tableMergeSignature(leftGrid);
    const rightSpans = tableMergeSignature(rightGrid);
    if (
      (leftSpans.length > 0 || rightSpans.length > 0) &&
      stable(leftSpans) !== stable(rightSpans)
    ) {
      layoutRebuilt = true;
      rebuiltReason = "merge_span_changed";
    } else {
      const leftWidths = logicalRowWidths(leftGrid);
      const rightWidths = logicalRowWidths(rightGrid);
      const leftWidthSet = new Set(leftWidths);
      const rightWidthSet = new Set(rightWidths);
      if (
        leftWidthSet.size > 1 ||
        rightWidthSet.size > 1 ||
        ((leftSpans.length > 0 || rightSpans.length > 0) &&
          leftWidths[0] !== rightWidths[0])
      ) {
        layoutRebuilt = true;
        rebuiltReason = "topology_rebuilt";
      } else {
        const lCols = leftGrid[0]?.length ?? 0;
        const rCols = rightGrid[0]?.length ?? 0;
        if (Math.abs(lCols - rCols) >= 3) {
          const lHeaders = new Set(
            (leftGrid[0] ?? []).map((c) => c.plainText).filter(Boolean),
          );
          const rHeaders = new Set(
            (rightGrid[0] ?? []).map((c) => c.plainText).filter(Boolean),
          );
          const sharedHeaders = [...lHeaders].filter((h) => rHeaders.has(h));
          let maxRowSim = 0;
          const profiles = ensureRowProfiles();
          for (let i = 0; i < leftGrid.length; i += 1) {
            for (let j = 0; j < rightGrid.length; j += 1) {
              maxRowSim = Math.max(
                maxRowSim,
                rowSimilarity(
                  leftGrid[i],
                  rightGrid[j],
                  undefined,
                  undefined,
                  profiles.left[i],
                  profiles.right[j],
                ),
              );
            }
          }
          if (sharedHeaders.length === 0 && maxRowSim < 0.25) {
            layoutRebuilt = true;
            rebuiltReason = "topology_rebuilt";
          }
        }
      }
    }
  }

  if (layoutRebuilt) {
    badges.push({
      category: "structure",
      label: "表格结构已重构",
    });
    return {
      detail: {
        kind: "table",
        layoutRebuilt: true,
        rebuiltReason,
        columns: [],
        rows: [],
        rowSegments: [],
        leftNormalizedRows: leftGrid,
        rightNormalizedRows: rightGrid,
        badges,
        stats: {
          rowsAdded: rightGrid.length,
          rowsRemoved: leftGrid.length,
          rowsModified: 0,
          colsAdded: 0,
          colsRemoved: 0,
          cellsModified: 0,
        },
      },
      badges,
    };
  }

  const columns = alignTableColumns(leftGrid, rightGrid);
  const rowProfiles =
    leftRowProfiles && rightRowProfiles
      ? { left: leftRowProfiles, right: rightRowProfiles }
      : ensureRowProfiles();
  const alignedRows = alignTableRows(
    leftGrid,
    rightGrid,
    leftRowNodes,
    rightRowNodes,
    rowProfiles.left,
    rowProfiles.right,
  );

  let rowsAdded = 0;
  let rowsRemoved = 0;
  let rowsModified = 0;
  let cellsModified = 0;
  const colsAdded = columns.filter((c) => c.status === "added").length;
  const colsRemoved = columns.filter((c) => c.status === "removed").length;

  const rows: KdocTableRowDiff[] = alignedRows.map((pair, rowIndex) => {
    const leftRow =
      pair.leftRowIndex !== null ? leftGrid[pair.leftRowIndex] : null;
    const rightRow =
      pair.rightRowIndex !== null ? rightGrid[pair.rightRowIndex] : null;
    const isHeader = Boolean(
      (leftRow && leftRow.some((c) => c.type === "tableHeader")) ||
      (rightRow && rightRow.some((c) => c.type === "tableHeader")),
    );

    const cells: KdocTableCellDiff[] = columns.map((col) => {
      const leftCell =
        leftRow && col.leftIndex !== null ? leftRow[col.leftIndex] : undefined;
      const rightCell =
        rightRow && col.rightIndex !== null
          ? rightRow[col.rightIndex]
          : undefined;

      if (!leftCell && rightCell) {
        return {
          status: "added",
          columnStatus: col.status,
          right: rightCell,
          spans: rightCell.plainText
            ? [{ kind: "added", text: rightCell.plainText }]
            : [],
          badges: [],
        };
      }
      if (leftCell && !rightCell) {
        return {
          status: "removed",
          columnStatus: col.status,
          left: leftCell,
          spans: leftCell.plainText
            ? [{ kind: "removed", text: leftCell.plainText }]
            : [],
          badges: [],
        };
      }
      if (!leftCell || !rightCell) {
        return {
          status: "unchanged",
          columnStatus: col.status,
          badges: [],
        };
      }

      const cellBadges = collectCellAttrBadges(leftCell, rightCell);
      // Text differences already imply content change; only identical text
      // needs the structural JSON comparison (marks/child attrs).
      const textDiffers = leftCell.plainText !== rightCell.plainText;
      const contentSame =
        !textDiffers &&
        canonicalStableWithoutId(leftCell.content) ===
          canonicalStableWithoutId(rightCell.content);
      if (contentSame && cellBadges.length === 0) {
        return {
          status: "unchanged",
          columnStatus: col.status,
          left: leftCell,
          right: rightCell,
          spans: leftCell.plainText
            ? [{ kind: "same", text: leftCell.plainText }]
            : [],
          badges: [],
        };
      }

      cellsModified += 1;
      const isSingleParagraphCell =
        leftCell.content.length === 1 &&
        rightCell.content.length === 1 &&
        leftCell.content[0]?.type === "paragraph" &&
        rightCell.content[0]?.type === "paragraph";
      if (isSingleParagraphCell) {
        const leftP = leftCell.content[0];
        const rightP = rightCell.content[0];
        const leftAlign =
          typeof leftP?.attrs?.align === "string" ? leftP.attrs.align : "left";
        const rightAlign =
          typeof rightP?.attrs?.align === "string"
            ? rightP.attrs.align
            : "left";
        const leftIndent =
          typeof leftP?.attrs?.indent === "number" ? leftP.attrs.indent : 0;
        const rightIndent =
          typeof rightP?.attrs?.indent === "number" ? rightP.attrs.indent : 0;
        if (leftAlign !== rightAlign) {
          const before = ALIGN_LABELS[leftAlign] ?? leftAlign;
          const after = ALIGN_LABELS[rightAlign] ?? rightAlign;
          cellBadges.push({
            category: "layout",
            label: `对齐：${before} → ${after}`,
            before,
            after,
          });
        }
        if (leftIndent !== rightIndent) {
          const before = leftIndent > 0 ? `${leftIndent} 档` : "无缩进";
          const after = rightIndent > 0 ? `${rightIndent} 档` : "无缩进";
          cellBadges.push({
            category: "layout",
            label: `缩进：${before} → ${after}`,
            before,
            after,
          });
        }
        let richOps: KdocRichInlineOp[] | undefined;
        if (paragraphHasRichInline(leftP) || paragraphHasRichInline(rightP)) {
          const leftRuns = extractInlineRuns(leftP?.content);
          const rightRuns = extractInlineRuns(rightP?.content);
          cellBadges.push(...describeMarkChanges(leftRuns, rightRuns));
          richOps = computeRichInlineDiff(leftRuns, rightRuns);
        }
        // The renderer falls back to inline spans for a lone plain-text
        // paragraph; the nested block diff would only rebuild the same detail.
        return {
          status: "modified",
          columnStatus: col.status,
          left: leftCell,
          right: rightCell,
          spans: safeInlineTextDiff(leftCell.plainText, rightCell.plainText),
          ...(richOps ? { richOps } : {}),
          badges: cellBadges,
        };
      }
      const childBlocks = diffBlockList(
        leftCell.content,
        rightCell.content,
        {
          ...options,
          collapseUnchanged: false,
        },
        headingNumbers,
      );
      return {
        status: "modified",
        columnStatus: col.status,
        left: leftCell,
        right: rightCell,
        spans: safeInlineTextDiff(leftCell.plainText, rightCell.plainText),
        childBlocks,
        badges: cellBadges,
      };
    });

    let rowStatus: KdocTableRowDiff["status"] = "unchanged";
    if (!leftRow && rightRow) {
      rowStatus = "added";
      rowsAdded += 1;
    } else if (leftRow && !rightRow) {
      rowStatus = "removed";
      rowsRemoved += 1;
    } else if (cells.some((c) => c.status !== "unchanged")) {
      rowStatus = "modified";
      rowsModified += 1;
    }

    return {
      rowIndex,
      status: rowStatus,
      leftRowIndex: pair.leftRowIndex,
      rightRowIndex: pair.rightRowIndex,
      isHeader,
      cells,
    };
  });

  if (colsAdded > 0) {
    badges.push({ category: "structure", label: `新增 ${colsAdded} 列` });
  }
  if (colsRemoved > 0) {
    badges.push({ category: "structure", label: `删除 ${colsRemoved} 列` });
  }

  const rowSegments = buildTableRowSegments(
    rows,
    options.tableCollapseThreshold,
    options.tableContextRows,
  );

  return {
    detail: {
      kind: "table",
      layoutRebuilt: false,
      columns,
      rows,
      rowSegments,
      leftNormalizedRows: leftGrid,
      rightNormalizedRows: rightGrid,
      badges,
      stats: {
        rowsAdded,
        rowsRemoved,
        rowsModified,
        colsAdded,
        colsRemoved,
        cellsModified,
      },
    },
    badges,
  };
}

/* ---------------------------------------------------------------- codeBlock */

const MAX_CODE_LCS_CELLS = 250000;

function computeCodeLinesDiff(
  leftText: string,
  rightText: string,
): { lines: KdocCodeDiffLine[]; truncated: boolean } {
  if (leftText === "" && rightText === "") {
    return { lines: [], truncated: false };
  }
  const a = leftText === "" ? [] : leftText.split("\n");
  const b = rightText === "" ? [] : rightText.split("\n");

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const out: KdocCodeDiffLine[] = [];
  for (let i = 0; i < prefix; i += 1) {
    out.push({
      kind: "unchanged",
      oldLineNumber: i + 1,
      newLineNumber: i + 1,
      text: a[i],
    });
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  let truncated = false;

  if (midA.length * midB.length > MAX_CODE_LCS_CELLS) {
    truncated = true;
    for (let i = 0; i < midA.length; i += 1) {
      out.push({
        kind: "removed",
        oldLineNumber: prefix + i + 1,
        newLineNumber: null,
        text: midA[i],
      });
    }
    for (let j = 0; j < midB.length; j += 1) {
      out.push({
        kind: "added",
        oldLineNumber: null,
        newLineNumber: prefix + j + 1,
        text: midB[j],
      });
    }
  } else {
    const cols = midB.length + 1;
    const dp = new Int32Array((midA.length + 1) * cols);
    for (let i = midA.length - 1; i >= 0; i -= 1) {
      const row = i * cols;
      const nextRow = (i + 1) * cols;
      for (let j = midB.length - 1; j >= 0; j -= 1) {
        dp[row + j] =
          midA[i] === midB[j]
            ? dp[nextRow + j + 1] + 1
            : Math.max(dp[nextRow + j], dp[row + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) {
        out.push({
          kind: "unchanged",
          oldLineNumber: prefix + i + 1,
          newLineNumber: prefix + j + 1,
          text: midA[i],
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        out.push({
          kind: "removed",
          oldLineNumber: prefix + i + 1,
          newLineNumber: null,
          text: midA[i],
        });
        i += 1;
      } else {
        out.push({
          kind: "added",
          oldLineNumber: null,
          newLineNumber: prefix + j + 1,
          text: midB[j],
        });
        j += 1;
      }
    }
    while (i < midA.length) {
      out.push({
        kind: "removed",
        oldLineNumber: prefix + i + 1,
        newLineNumber: null,
        text: midA[i],
      });
      i += 1;
    }
    while (j < midB.length) {
      out.push({
        kind: "added",
        oldLineNumber: null,
        newLineNumber: prefix + j + 1,
        text: midB[j],
      });
      j += 1;
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oldIdx = a.length - suffix + s;
    const newIdx = b.length - suffix + s;
    out.push({
      kind: "unchanged",
      oldLineNumber: oldIdx + 1,
      newLineNumber: newIdx + 1,
      text: a[oldIdx],
    });
  }

  // Attach word-level highlights on adjacent removed/added line pairs.
  let idx = 0;
  while (idx < out.length) {
    if (out[idx].kind === "unchanged") {
      idx += 1;
      continue;
    }
    const removedIdx: number[] = [];
    const addedIdx: number[] = [];
    while (idx < out.length && out[idx].kind !== "unchanged") {
      if (out[idx].kind === "removed") removedIdx.push(idx);
      else addedIdx.push(idx);
      idx += 1;
    }
    const pairs = Math.min(removedIdx.length, addedIdx.length);
    for (let k = 0; k < pairs; k += 1) {
      const rem = out[removedIdx[k]];
      const add = out[addedIdx[k]];
      const spans = inlineTextDiff(rem.text, add.text);
      if (spans) {
        rem.inlineSpans = spans.filter((s) => s.kind !== "added");
        add.inlineSpans = spans.filter((s) => s.kind !== "removed");
      }
    }
  }

  return { lines: out, truncated };
}

function buildCodeSegments(
  lines: readonly KdocCodeDiffLine[],
  collapseThreshold: number,
  contextLines: number,
): KdocCodeDiffSegment[] {
  if (lines.length === 0) return [];
  const hasChange = lines.some((l) => l.kind !== "unchanged");
  if (!hasChange) {
    if (lines.length <= collapseThreshold || lines.length - contextLines < 2) {
      return lines.map((line) => ({ kind: "line", line }));
    }
    const visible = lines.slice(0, contextLines);
    const hidden = lines.slice(contextLines);
    return [
      ...visible.map((line) => ({ kind: "line" as const, line })),
      {
        kind: "collapsed_lines",
        id: "code-fold-1",
        count: hidden.length,
        lines: hidden,
      },
    ];
  }

  const segments: KdocCodeDiffSegment[] = [];
  let foldSeq = 0;
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== "unchanged") {
      segments.push({ kind: "line", line: lines[i] });
      i += 1;
      continue;
    }
    const start = i;
    while (i < lines.length && lines[i].kind === "unchanged") {
      i += 1;
    }
    const run = lines.slice(start, i);
    const atStart = start === 0;
    const atEnd = i === lines.length;
    const keepHead = atStart ? 0 : Math.min(contextLines, run.length);
    const keepTail = atEnd ? 0 : Math.min(contextLines, run.length - keepHead);
    const hiddenCount = run.length - keepHead - keepTail;

    if (run.length <= collapseThreshold || hiddenCount < 2) {
      for (const line of run) {
        segments.push({ kind: "line", line });
      }
      continue;
    }

    for (let k = 0; k < keepHead; k += 1) {
      segments.push({ kind: "line", line: run[k] });
    }
    foldSeq += 1;
    const hidden = run.slice(keepHead, run.length - keepTail);
    segments.push({
      kind: "collapsed_lines",
      id: `code-fold-${foldSeq}`,
      count: hidden.length,
      lines: hidden,
    });
    for (let k = run.length - keepTail; k < run.length; k += 1) {
      segments.push({ kind: "line", line: run[k] });
    }
  }
  return segments;
}

function buildCodeBlockDiffDetail(
  leftNode: JSONContent | undefined,
  rightNode: JSONContent | undefined,
  options: ResolvedOptions,
): { detail: KdocCodeBlockDiffDetail; badges: KdocSemanticBadge[] } {
  const leftLang =
    typeof leftNode?.attrs?.language === "string"
      ? leftNode.attrs.language
      : "";
  const rightLang =
    typeof rightNode?.attrs?.language === "string"
      ? rightNode.attrs.language
      : "";
  const leftCode = (leftNode?.content ?? [])
    .map((c) => c.text ?? "")
    .join("\n");
  const rightCode = (rightNode?.content ?? [])
    .map((c) => c.text ?? "")
    .join("\n");

  const badges: KdocSemanticBadge[] = [];
  const languageChanged =
    Boolean(leftNode && rightNode) && leftLang !== rightLang;
  if (languageChanged) {
    const before = leftLang || "纯文本";
    const after = rightLang || "纯文本";
    badges.push({
      category: "attribute",
      label: `语言：${before} → ${after}`,
      before,
      after,
    });
  }

  const { lines, truncated } = computeCodeLinesDiff(leftCode, rightCode);
  const segments = buildCodeSegments(
    lines,
    options.codeCollapseThreshold,
    options.codeContextLines,
  );
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const line of lines) {
    if (line.kind === "added") added += 1;
    else if (line.kind === "removed") removed += 1;
    else unchanged += 1;
  }

  return {
    detail: {
      kind: "codeBlock",
      leftLanguage: leftLang,
      rightLanguage: rightLang,
      languageChanged,
      lines,
      segments,
      truncated,
      stats: { added, removed, unchanged },
    },
    badges,
  };
}

function normalizeDiagramAlign(value: unknown): "left" | "center" | "right" {
  return value === "left" || value === "right" ? value : "center";
}

function buildMermaidBlockDiffDetail(
  leftNode: JSONContent | undefined,
  rightNode: JSONContent | undefined,
  options: ResolvedOptions,
): { detail: KdocMermaidDiffDetail; badges: KdocSemanticBadge[] } {
  const leftCode =
    typeof leftNode?.attrs?.code === "string" ? leftNode.attrs.code : "";
  const rightCode =
    typeof rightNode?.attrs?.code === "string" ? rightNode.attrs.code : "";
  const leftAlign = normalizeDiagramAlign(leftNode?.attrs?.align);
  const rightAlign = normalizeDiagramAlign(rightNode?.attrs?.align);

  const badges: KdocSemanticBadge[] = [];
  const alignChanged =
    Boolean(leftNode && rightNode) && leftAlign !== rightAlign;
  if (Boolean(leftNode && rightNode) && leftCode !== rightCode) {
    badges.push({
      category: "attribute",
      label: "图表源码变更",
      before: leftCode,
      after: rightCode,
    });
  }
  if (alignChanged) {
    badges.push({
      category: "layout",
      label: `对齐：${leftAlign} → ${rightAlign}`,
      before: leftAlign,
      after: rightAlign,
    });
  }

  const { lines, truncated } = computeCodeLinesDiff(leftCode, rightCode);
  const segments = buildCodeSegments(
    lines,
    options.codeCollapseThreshold,
    options.codeContextLines,
  );
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const line of lines) {
    if (line.kind === "added") added += 1;
    else if (line.kind === "removed") removed += 1;
    else unchanged += 1;
  }

  return {
    detail: {
      kind: "mermaidBlock",
      leftCode,
      rightCode,
      leftAlign,
      rightAlign,
      alignChanged,
      lines,
      segments,
      truncated,
      stats: { added, removed, unchanged },
    },
    badges,
  };
}

/* ----------------------------------------------------------- block details */

function formatImageAltLabel(info: KdocImageSideInfo): string {
  if (info.altTextMode === "default") return "（素材默认）";
  if (info.altTextMode === "empty_override") return "（显式空 AltText）";
  return info.altText ?? "";
}

function extractImageSide(node: JSONContent): KdocImageSideInfo {
  const attrs = (node.attrs ?? {}) as Record<string, unknown>;
  const assetId = typeof attrs.assetId === "string" ? attrs.assetId : "";
  const src =
    typeof attrs.src === "string" && attrs.src.trim()
      ? attrs.src.trim()
      : undefined;
  let altTextMode: KdocImageSideInfo["altTextMode"] = "default";
  let altText: string | undefined;
  if (typeof attrs.altText === "string") {
    if (attrs.altText === "") {
      altTextMode = "empty_override";
      altText = "";
    } else {
      altTextMode = "custom";
      altText = attrs.altText;
    }
  }
  const width = typeof attrs.width === "number" ? attrs.width : undefined;
  const height = typeof attrs.height === "number" ? attrs.height : undefined;
  const align =
    attrs.align === "center" || attrs.align === "right" ? attrs.align : "left";
  return {
    assetId,
    ...(src ? { src } : {}),
    altText,
    altTextMode,
    width,
    height,
    align,
  };
}

function formatImageSize(info: KdocImageSideInfo): string {
  if (info.width === undefined && info.height === undefined) return "自适应";
  return `${info.width ?? "auto"} × ${info.height ?? "auto"}px`;
}

function extractDrawingSide(node: JSONContent): KdocDrawingSideInfo {
  const attrs = (node.attrs ?? {}) as Record<string, unknown>;
  const drawingId = typeof attrs.drawingId === "string" ? attrs.drawingId : "";
  const version =
    typeof attrs.version === "number" && Number.isInteger(attrs.version)
      ? attrs.version
      : 1;
  const title =
    typeof attrs.title === "string" && attrs.title.trim()
      ? attrs.title.trim()
      : undefined;
  const width = typeof attrs.width === "number" ? attrs.width : undefined;
  const align =
    attrs.align === "left" || attrs.align === "right" ? attrs.align : "center";
  return { drawingId, version, title, width, align };
}

function buildDrawingBlockDiffDetail(
  leftNode: JSONContent | undefined,
  rightNode: JSONContent | undefined,
): { detail: KdocDrawingDiffDetail; badges: KdocSemanticBadge[] } {
  const left = leftNode ? extractDrawingSide(leftNode) : undefined;
  const right = rightNode ? extractDrawingSide(rightNode) : undefined;
  const badges: KdocSemanticBadge[] = [];

  const drawingIdChanged = Boolean(
    left && right && left.drawingId !== right.drawingId,
  );
  const versionChanged = Boolean(
    left && right && left.version !== right.version,
  );
  const titleChanged = Boolean(
    left && right && (left.title ?? "") !== (right.title ?? ""),
  );
  const widthChanged = Boolean(left && right && left.width !== right.width);
  const alignChanged = Boolean(left && right && left.align !== right.align);

  if (left && right) {
    if (drawingIdChanged) {
      badges.push({
        category: "attribute",
        label: `画板更换：${left.drawingId} → ${right.drawingId}`,
        before: left.drawingId,
        after: right.drawingId,
      });
    }
    if (versionChanged) {
      badges.push({
        category: "attribute",
        label: `版本：v${left.version} → v${right.version}`,
        before: `v${left.version}`,
        after: `v${right.version}`,
      });
    }
    if (titleChanged) {
      badges.push({
        category: "attribute",
        label: `标题：${left.title ?? "无"} → ${right.title ?? "无"}`,
        before: left.title ?? "无",
        after: right.title ?? "无",
      });
    }
    if (widthChanged) {
      const before = left.width ? `${left.width}px` : "自适应";
      const after = right.width ? `${right.width}px` : "自适应";
      badges.push({
        category: "layout",
        label: `宽幅：${before} → ${after}`,
        before,
        after,
      });
    }
    if (alignChanged) {
      const before = ALIGN_LABELS[left.align] ?? left.align;
      const after = ALIGN_LABELS[right.align] ?? right.align;
      badges.push({
        category: "layout",
        label: `对齐：${before} → ${after}`,
        before,
        after,
      });
    }
  }

  return {
    detail: {
      kind: "drawingBlock",
      drawingIdChanged,
      versionChanged,
      titleChanged,
      widthChanged,
      alignChanged,
      left,
      right,
    },
    badges,
  };
}

function buildParagraphDiffDetail(
  leftNode: JSONContent | undefined,
  rightNode: JSONContent | undefined,
  blockType: string,
  headingNumbers?: HeadingNumberMaps,
): { detail: KdocParagraphDiffDetail; badges: KdocSemanticBadge[] } {
  const leftAttrs = (leftNode?.attrs ?? {}) as Record<string, unknown>;
  const rightAttrs = (rightNode?.attrs ?? {}) as Record<string, unknown>;
  const leftAlign =
    typeof leftAttrs.align === "string" ? leftAttrs.align : "left";
  const rightAlign =
    typeof rightAttrs.align === "string" ? rightAttrs.align : "left";
  const leftIndent =
    typeof leftAttrs.indent === "number" ? leftAttrs.indent : 0;
  const rightIndent =
    typeof rightAttrs.indent === "number" ? rightAttrs.indent : 0;
  const leftLevel =
    leftNode?.type === "heading"
      ? Math.min(6, Math.max(1, Number(leftAttrs.level) || 2))
      : undefined;
  const rightLevel =
    rightNode?.type === "heading"
      ? Math.min(6, Math.max(1, Number(rightAttrs.level) || 2))
      : undefined;
  const leftNumbering =
    leftNode?.type === "heading" ? leftAttrs.numbering === true : undefined;
  const rightNumbering =
    rightNode?.type === "heading" ? rightAttrs.numbering === true : undefined;
  const leftNumberingStart =
    leftNumbering &&
    typeof leftAttrs.numberingStart === "number" &&
    Number.isSafeInteger(leftAttrs.numberingStart) &&
    leftAttrs.numberingStart >= 1
      ? leftAttrs.numberingStart
      : undefined;
  const rightNumberingStart =
    rightNumbering &&
    typeof rightAttrs.numberingStart === "number" &&
    Number.isSafeInteger(rightAttrs.numberingStart) &&
    rightAttrs.numberingStart >= 1
      ? rightAttrs.numberingStart
      : undefined;
  const leftHeadingNumber = lookupHeadingNumber(headingNumbers?.left, leftNode);
  const rightHeadingNumber = lookupHeadingNumber(
    headingNumbers?.right,
    rightNode,
  );

  const leftRuns = extractInlineRuns(leftNode?.content);
  const rightRuns = extractInlineRuns(rightNode?.content);
  const leftPlainText = runsToPlainText(leftRuns);
  const rightPlainText = runsToPlainText(rightRuns);
  const textChanged = leftPlainText !== rightPlainText;

  const spans =
    leftNode && rightNode
      ? safeInlineTextDiff(leftPlainText, rightPlainText)
      : leftNode
        ? leftPlainText
          ? [{ kind: "removed" as const, text: leftPlainText }]
          : []
        : rightPlainText
          ? [{ kind: "added" as const, text: rightPlainText }]
          : [];

  const badges: KdocSemanticBadge[] = [];
  if (leftNode && rightNode) {
    if (leftNode.type !== rightNode.type) {
      badges.push({
        category: "structure",
        label: `块类型：${leftNode.type} → ${rightNode.type}`,
        before: leftNode.type,
        after: rightNode.type,
      });
    }
    if (
      leftLevel !== undefined &&
      rightLevel !== undefined &&
      leftLevel !== rightLevel
    ) {
      badges.push({
        category: "attribute",
        label: `标题级别：H${leftLevel} → H${rightLevel}`,
        before: `H${leftLevel}`,
        after: `H${rightLevel}`,
      });
    }
    if (
      leftNumbering !== undefined &&
      rightNumbering !== undefined &&
      leftNumbering !== rightNumbering
    ) {
      const before = leftNumbering ? "开启" : "关闭";
      const after = rightNumbering ? "开启" : "关闭";
      badges.push({
        category: "attribute",
        label: `标题编号：${before} → ${after}`,
        before,
        after,
      });
    } else if (
      leftNumbering &&
      rightNumbering &&
      leftNumberingStart !== rightNumberingStart
    ) {
      const before =
        leftNumberingStart !== undefined ? String(leftNumberingStart) : "自动";
      const after =
        rightNumberingStart !== undefined
          ? String(rightNumberingStart)
          : "自动";
      badges.push({
        category: "attribute",
        label: `编号起始值：${before} → ${after}`,
        before,
        after,
      });
    }
    if (leftAlign !== rightAlign) {
      const before = ALIGN_LABELS[leftAlign] ?? leftAlign;
      const after = ALIGN_LABELS[rightAlign] ?? rightAlign;
      badges.push({
        category: "layout",
        label: `对齐：${before} → ${after}`,
        before,
        after,
      });
    }
    if (leftIndent !== rightIndent) {
      const before = leftIndent > 0 ? `${leftIndent} 档` : "无缩进";
      const after = rightIndent > 0 ? `${rightIndent} 档` : "无缩进";
      badges.push({
        category: "layout",
        label: `缩进：${before} → ${after}`,
        before,
        after,
      });
    }
    badges.push(...describeMarkChanges(leftRuns, rightRuns));
  }

  const formatOnlyChanged =
    Boolean(leftNode && rightNode) &&
    !textChanged &&
    (badges.length > 0 ||
      canonicalStableWithoutId(leftNode?.content ?? []) !==
        canonicalStableWithoutId(rightNode?.content ?? []));

  const richOps =
    Boolean(leftNode && rightNode) && (textChanged || formatOnlyChanged)
      ? computeRichInlineDiff(leftRuns, rightRuns)
      : undefined;

  const detail: KdocParagraphDiffDetail = {
    kind: "text",
    leftAlign,
    rightAlign,
    leftIndent,
    rightIndent,
    ...(blockType === "heading" ||
    leftLevel !== undefined ||
    rightLevel !== undefined
      ? {
          leftLevel,
          rightLevel,
          ...(leftNumbering !== undefined ? { leftNumbering } : {}),
          ...(rightNumbering !== undefined ? { rightNumbering } : {}),
          ...(leftNumberingStart !== undefined ? { leftNumberingStart } : {}),
          ...(rightNumberingStart !== undefined ? { rightNumberingStart } : {}),
          ...(leftHeadingNumber !== undefined ? { leftHeadingNumber } : {}),
          ...(rightHeadingNumber !== undefined ? { rightHeadingNumber } : {}),
        }
      : {}),
    leftPlainText,
    rightPlainText,
    spans,
    ...(richOps ? { richOps } : {}),
    textChanged,
    formatOnlyChanged,
    leftRuns,
    rightRuns,
  };
  return { detail, badges };
}

function buildListDiffDetail(
  leftNode: JSONContent | undefined,
  rightNode: JSONContent | undefined,
  listType: KdocListDiffDetail["listType"],
  options: ResolvedOptions,
  headingNumbers?: HeadingNumberMaps,
): { detail: KdocListDiffDetail; badges: KdocSemanticBadge[] } {
  const leftStart =
    listType === "orderedList"
      ? typeof leftNode?.attrs?.start === "number"
        ? leftNode.attrs.start
        : 1
      : undefined;
  const rightStart =
    listType === "orderedList"
      ? typeof rightNode?.attrs?.start === "number"
        ? rightNode.attrs.start
        : 1
      : undefined;
  const startChanged =
    listType === "orderedList" &&
    Boolean(leftNode && rightNode) &&
    leftStart !== rightStart;

  const badges: KdocSemanticBadge[] = [];
  if (startChanged) {
    badges.push({
      category: "attribute",
      label: `起始编号：${leftStart} → ${rightStart}`,
      before: String(leftStart),
      after: String(rightStart),
    });
  }

  const leftItems = leftNode?.content ?? [];
  const rightItems = rightNode?.content ?? [];
  const slots = alignSequence(leftItems, rightItems, options);

  const items: KdocListItemDiff[] = slots.map((slot, idx) => {
    const lItem =
      slot.leftIndex !== null ? leftItems[slot.leftIndex] : undefined;
    const rItem =
      slot.rightIndex !== null ? rightItems[slot.rightIndex] : undefined;
    const itemType: KdocListItemDiff["itemType"] =
      listType === "taskList"
        ? "taskItem"
        : listType === "steps"
          ? "step"
          : "listItem";
    const id =
      extractBlockId(rItem) ?? extractBlockId(lItem) ?? `${itemType}-${idx}`;

    const itemBadges: KdocSemanticBadge[] = [];
    let leftChecked: boolean | undefined;
    let rightChecked: boolean | undefined;
    let checkedChanged = false;
    if (itemType === "taskItem") {
      leftChecked = lItem ? lItem.attrs?.checked === true : undefined;
      rightChecked = rItem ? rItem.attrs?.checked === true : undefined;
      checkedChanged = Boolean(lItem && rItem && leftChecked !== rightChecked);
      if (checkedChanged) {
        const before = leftChecked ? "☑ 已完成" : "☐ 未完成";
        const after = rightChecked ? "☑ 已完成" : "☐ 未完成";
        itemBadges.push({
          category: "state",
          label: `状态：${before} → ${after}`,
          before,
          after,
        });
      }
    }

    const leftNumber =
      slot.leftIndex !== null &&
      (listType === "orderedList" || listType === "steps")
        ? (leftStart ?? 1) + slot.leftIndex
        : undefined;
    const rightNumber =
      slot.rightIndex !== null &&
      (listType === "orderedList" || listType === "steps")
        ? (rightStart ?? 1) + slot.rightIndex
        : undefined;

    const children = diffBlockList(
      lItem?.content ?? [],
      rItem?.content ?? [],
      {
        ...options,
        collapseUnchanged: false,
      },
      headingNumbers,
    );

    let status: KdocBlockDiffStatus;
    if (slot.kind === "removed") {
      status = "removed";
    } else if (slot.kind === "added") {
      status = "added";
    } else {
      const contentModified =
        checkedChanged ||
        children.some((c) => c.status !== "unchanged") ||
        canonicalStableWithoutId(lItem) !== canonicalStableWithoutId(rItem);
      if (slot.moved) {
        status = contentModified ? "moved_and_modified" : "moved";
      } else {
        status = contentModified ? "modified" : "unchanged";
      }
    }

    return {
      id,
      itemType,
      status,
      matchedBy: slot.matchedBy,
      ...(slot.similarityScore !== undefined
        ? { similarityScore: slot.similarityScore }
        : {}),
      ...(leftNumber !== undefined ? { leftNumber } : {}),
      ...(rightNumber !== undefined ? { rightNumber } : {}),
      ...(leftChecked !== undefined ? { leftChecked } : {}),
      ...(rightChecked !== undefined ? { rightChecked } : {}),
      ...(itemType === "taskItem" ? { checkedChanged } : {}),
      badges: itemBadges,
      children,
      ...(lItem ? { left: lItem } : {}),
      ...(rItem ? { right: rItem } : {}),
    };
  });

  return {
    detail: {
      kind: "list",
      listType,
      ...(leftStart !== undefined ? { leftStart } : {}),
      ...(rightStart !== undefined ? { rightStart } : {}),
      startChanged,
      items,
    },
    badges,
  };
}

function buildTabsDiffDetail(
  leftNode: JSONContent | undefined,
  rightNode: JSONContent | undefined,
  options: ResolvedOptions,
  headingNumbers?: HeadingNumberMaps,
): { detail: KdocTabsDiffDetail; badges: KdocSemanticBadge[] } {
  const leftTabs = leftNode?.content ?? [];
  const rightTabs = rightNode?.content ?? [];

  // Match remaining unmatched tabs by exact label before content similarity.
  const slots = alignSequence(
    leftTabs,
    rightTabs,
    options,
    (remLeft, remRight) => {
      const pairs: AlignedPair[] = [];
      const usedR = new Set<number>();
      for (const l of remLeft) {
        const lLabel =
          typeof l.node.attrs?.label === "string" ? l.node.attrs.label : "";
        if (!lLabel) continue;
        const r = remRight.find(
          (candidate) =>
            !usedR.has(candidate.index) &&
            candidate.node.attrs?.label === lLabel,
        );
        if (r) {
          pairs.push({
            leftIndex: l.index,
            rightIndex: r.index,
            matchedBy: "id",
          });
          usedR.add(r.index);
        }
      }
      return pairs;
    },
  );

  const tabs: KdocTabDiffItem[] = slots.map((slot, idx) => {
    const lTab = slot.leftIndex !== null ? leftTabs[slot.leftIndex] : undefined;
    const rTab =
      slot.rightIndex !== null ? rightTabs[slot.rightIndex] : undefined;
    const leftLabel =
      typeof lTab?.attrs?.label === "string" ? lTab.attrs.label : undefined;
    const rightLabel =
      typeof rTab?.attrs?.label === "string" ? rTab.attrs.label : undefined;
    const labelChanged = Boolean(lTab && rTab && leftLabel !== rightLabel);
    const labelSpans =
      lTab && rTab
        ? safeInlineTextDiff(leftLabel ?? "", rightLabel ?? "")
        : lTab
          ? leftLabel
            ? [{ kind: "removed" as const, text: leftLabel }]
            : []
          : rightLabel
            ? [{ kind: "added" as const, text: rightLabel }]
            : [];

    const children = diffBlockList(
      lTab?.content ?? [],
      rTab?.content ?? [],
      {
        ...options,
        collapseUnchanged: false,
      },
      headingNumbers,
    );

    let status: KdocBlockDiffStatus;
    if (slot.kind === "removed") status = "removed";
    else if (slot.kind === "added") status = "added";
    else {
      const contentModified =
        labelChanged ||
        children.some((c) => c.status !== "unchanged") ||
        canonicalStableWithoutId(lTab) !== canonicalStableWithoutId(rTab);
      if (slot.moved) {
        status = contentModified ? "moved_and_modified" : "moved";
      } else {
        status = contentModified ? "modified" : "unchanged";
      }
    }

    const marker: KdocTabDiffItem["marker"] =
      status === "added"
        ? "+"
        : status === "removed"
          ? "-"
          : status === "modified" || status === "moved_and_modified"
            ? "•"
            : status === "moved"
              ? "~"
              : null;

    return {
      id: extractBlockId(rTab) ?? extractBlockId(lTab) ?? `tab-${idx}`,
      status,
      matchedBy: slot.matchedBy,
      ...(slot.similarityScore !== undefined
        ? { similarityScore: slot.similarityScore }
        : {}),
      marker,
      ...(leftLabel !== undefined ? { leftLabel } : {}),
      ...(rightLabel !== undefined ? { rightLabel } : {}),
      labelSpans,
      labelChanged,
      hasChanges: status !== "unchanged",
      children,
      ...(lTab ? { left: lTab } : {}),
      ...(rTab ? { right: rTab } : {}),
    };
  });

  const changedTabIndices: number[] = [];
  tabs.forEach((tab, idx) => {
    if (tab.hasChanges) changedTabIndices.push(idx);
  });
  const defaultSelectedIndex =
    changedTabIndices.length > 0 ? changedTabIndices[0] : 0;

  const badges: KdocSemanticBadge[] = [];
  if (changedTabIndices.length > 0) {
    badges.push({
      category: "structure",
      label: `${changedTabIndices.length} 个页签有变更`,
    });
  }

  return {
    detail: {
      kind: "tabs",
      tabs,
      defaultSelectedIndex,
      changedTabIndices,
    },
    badges,
  };
}

function buildColumnsDiffDetail(
  leftNode: JSONContent | undefined,
  rightNode: JSONContent | undefined,
  options: ResolvedOptions,
  headingNumbers?: HeadingNumberMaps,
): { detail: KdocColumnsDiffDetail; badges: KdocSemanticBadge[] } {
  const leftGap =
    typeof leftNode?.attrs?.gap === "number" ? leftNode.attrs.gap : undefined;
  const rightGap =
    typeof rightNode?.attrs?.gap === "number" ? rightNode.attrs.gap : undefined;
  const gapChanged = Boolean(leftNode && rightNode && leftGap !== rightGap);

  const badges: KdocSemanticBadge[] = [];
  if (gapChanged) {
    const before = leftGap !== undefined ? `${leftGap}px` : "默认";
    const after = rightGap !== undefined ? `${rightGap}px` : "默认";
    badges.push({
      category: "layout",
      label: `栏间距：${before} → ${after}`,
      before,
      after,
    });
  }

  const leftCols = leftNode?.content ?? [];
  const rightCols = rightNode?.content ?? [];
  const slots = alignSequence(leftCols, rightCols, options);

  const columns: KdocColumnDiffItem[] = slots.map((slot, idx) => {
    const lCol = slot.leftIndex !== null ? leftCols[slot.leftIndex] : undefined;
    const rCol =
      slot.rightIndex !== null ? rightCols[slot.rightIndex] : undefined;
    const leftWidth =
      typeof lCol?.attrs?.width === "number" ? lCol.attrs.width : undefined;
    const rightWidth =
      typeof rCol?.attrs?.width === "number" ? rCol.attrs.width : undefined;
    const widthChanged = Boolean(lCol && rCol && leftWidth !== rightWidth);
    const colBadges: KdocSemanticBadge[] = [];
    if (widthChanged) {
      const before = leftWidth !== undefined ? `${leftWidth}%` : "等宽";
      const after = rightWidth !== undefined ? `${rightWidth}%` : "等宽";
      colBadges.push({
        category: "layout",
        label: `栏宽：${before} → ${after}`,
        before,
        after,
      });
    }

    const children = diffBlockList(
      lCol?.content ?? [],
      rCol?.content ?? [],
      {
        ...options,
        collapseUnchanged: false,
      },
      headingNumbers,
    );

    let status: KdocBlockDiffStatus;
    if (slot.kind === "removed") status = "removed";
    else if (slot.kind === "added") status = "added";
    else {
      const contentModified =
        widthChanged ||
        children.some((c) => c.status !== "unchanged") ||
        canonicalStableWithoutId(lCol) !== canonicalStableWithoutId(rCol);
      if (slot.moved) {
        status = contentModified ? "moved_and_modified" : "moved";
      } else {
        status = contentModified ? "modified" : "unchanged";
      }
    }

    return {
      id: extractBlockId(rCol) ?? extractBlockId(lCol) ?? `column-${idx}`,
      index: idx,
      status,
      matchedBy: slot.matchedBy,
      ...(slot.similarityScore !== undefined
        ? { similarityScore: slot.similarityScore }
        : {}),
      ...(leftWidth !== undefined ? { leftWidth } : {}),
      ...(rightWidth !== undefined ? { rightWidth } : {}),
      widthChanged,
      badges: colBadges,
      children,
      ...(lCol ? { left: lCol } : {}),
      ...(rCol ? { right: rCol } : {}),
    };
  });

  const changedCount = columns.filter((c) => c.status !== "unchanged").length;
  if (changedCount > 0) {
    badges.push({
      category: "structure",
      label: `${changedCount} 个分栏列有变更`,
    });
  }

  return {
    detail: {
      kind: "columns",
      ...(leftGap !== undefined ? { leftGap } : {}),
      ...(rightGap !== undefined ? { rightGap } : {}),
      gapChanged,
      columns,
    },
    badges,
  };
}

function buildBlockDetail(
  leftNode: JSONContent | undefined,
  rightNode: JSONContent | undefined,
  options: ResolvedOptions,
  headingNumbers?: HeadingNumberMaps,
): { detail: KdocBlockDiffDetail; badges: KdocSemanticBadge[] } {
  const type = String(rightNode?.type ?? leftNode?.type ?? "unknown");

  switch (type) {
    case "paragraph":
    case "heading":
      return buildParagraphDiffDetail(
        leftNode,
        rightNode,
        type,
        headingNumbers,
      );

    case "table":
      return buildTableDiffDetail(leftNode, rightNode, options, headingNumbers);

    case "codeBlock":
      return buildCodeBlockDiffDetail(leftNode, rightNode, options);

    case "mermaidBlock":
      return buildMermaidBlockDiffDetail(leftNode, rightNode, options);

    case "drawingBlock":
      return buildDrawingBlockDiffDetail(leftNode, rightNode);

    case "bulletList":
    case "orderedList":
    case "taskList":
    case "steps":
      return buildListDiffDetail(
        leftNode,
        rightNode,
        type,
        options,
        headingNumbers,
      );

    case "tabs":
      return buildTabsDiffDetail(leftNode, rightNode, options, headingNumbers);

    case "columns":
      return buildColumnsDiffDetail(
        leftNode,
        rightNode,
        options,
        headingNumbers,
      );

    case "section":
    case "callout":
    case "blockquote":
    case "details": {
      const badges: KdocSemanticBadge[] = [];
      const children = diffBlockList(
        leftNode?.content ?? [],
        rightNode?.content ?? [],
        { ...options, collapseUnchanged: false },
        headingNumbers,
      );

      let leftCalloutKind: string | undefined;
      let rightCalloutKind: string | undefined;
      if (type === "callout") {
        leftCalloutKind =
          typeof leftNode?.attrs?.kind === "string"
            ? leftNode.attrs.kind
            : undefined;
        rightCalloutKind =
          typeof rightNode?.attrs?.kind === "string"
            ? rightNode.attrs.kind
            : undefined;
        if (
          leftCalloutKind &&
          rightCalloutKind &&
          leftCalloutKind !== rightCalloutKind
        ) {
          const before = CALLOUT_LABELS[leftCalloutKind] ?? leftCalloutKind;
          const after = CALLOUT_LABELS[rightCalloutKind] ?? rightCalloutKind;
          badges.push({
            category: "attribute",
            label: `类型：${before} → ${after}`,
            before,
            after,
          });
        }
      }

      let leftSummary: string | undefined;
      let rightSummary: string | undefined;
      let summarySpans: InlineDiffSpan[] | undefined;
      if (type === "details") {
        leftSummary =
          typeof leftNode?.attrs?.summary === "string"
            ? leftNode.attrs.summary
            : undefined;
        rightSummary =
          typeof rightNode?.attrs?.summary === "string"
            ? rightNode.attrs.summary
            : undefined;
        if (leftNode && rightNode && leftSummary !== rightSummary) {
          summarySpans = safeInlineTextDiff(
            leftSummary ?? "",
            rightSummary ?? "",
          );
          badges.push({
            category: "attribute",
            label: `折叠摘要：${leftSummary ?? ""} → ${rightSummary ?? ""}`,
            before: leftSummary,
            after: rightSummary,
          });
        } else if (leftSummary || rightSummary) {
          const text = rightSummary ?? leftSummary ?? "";
          summarySpans = [
            {
              kind: leftNode ? (rightNode ? "same" : "removed") : "added",
              text,
            },
          ];
        }
      }

      const hasInnerOrSummaryChange =
        !leftNode ||
        !rightNode ||
        badges.length > 0 ||
        children.some((c) => c.status !== "unchanged");

      return {
        detail: {
          kind: "container",
          containerType: type,
          ...(leftCalloutKind !== undefined ? { leftCalloutKind } : {}),
          ...(rightCalloutKind !== undefined ? { rightCalloutKind } : {}),
          ...(leftSummary !== undefined ? { leftSummary } : {}),
          ...(rightSummary !== undefined ? { rightSummary } : {}),
          ...(summarySpans !== undefined ? { summarySpans } : {}),
          defaultOpen: type === "details" ? hasInnerOrSummaryChange : true,
          children,
        },
        badges,
      };
    }

    case "image": {
      const leftInfo = leftNode ? extractImageSide(leftNode) : undefined;
      const rightInfo = rightNode ? extractImageSide(rightNode) : undefined;
      const assetIdChanged = Boolean(
        leftInfo && rightInfo && leftInfo.assetId !== rightInfo.assetId,
      );
      const srcChanged = Boolean(
        leftInfo && rightInfo && (leftInfo.src ?? "") !== (rightInfo.src ?? ""),
      );
      const badges: KdocSemanticBadge[] = [];
      if (leftInfo && rightInfo) {
        if (assetIdChanged) {
          const leftLabel =
            leftInfo.assetId || (leftInfo.src ? "外部图片" : "");
          const rightLabel =
            rightInfo.assetId || (rightInfo.src ? "外部图片" : "");
          badges.push({
            category: "resource",
            label: `图片资源：${leftLabel} → ${rightLabel}`,
            before: leftLabel,
            after: rightLabel,
          });
        } else if (srcChanged) {
          badges.push({
            category: "resource",
            label: "图片资源地址已变更",
            before: leftInfo.src ?? "",
            after: rightInfo.src ?? "",
          });
        }
        if (
          leftInfo.altTextMode !== rightInfo.altTextMode ||
          leftInfo.altText !== rightInfo.altText
        ) {
          const before = formatImageAltLabel(leftInfo);
          const after = formatImageAltLabel(rightInfo);
          badges.push({
            category: "attribute",
            label: `替代文本：${before} → ${after}`,
            before,
            after,
          });
        }
        if (
          leftInfo.width !== rightInfo.width ||
          leftInfo.height !== rightInfo.height
        ) {
          const before = formatImageSize(leftInfo);
          const after = formatImageSize(rightInfo);
          badges.push({
            category: "layout",
            label: `尺寸：${before} → ${after}`,
            before,
            after,
          });
        }
        if (leftInfo.align !== rightInfo.align) {
          const before = ALIGN_LABELS[leftInfo.align] ?? leftInfo.align;
          const after = ALIGN_LABELS[rightInfo.align] ?? rightInfo.align;
          badges.push({
            category: "layout",
            label: `对齐：${before} → ${after}`,
            before,
            after,
          });
        }
      }
      return {
        detail: {
          kind: "image",
          assetIdChanged,
          ...(srcChanged ? { srcChanged } : {}),
          ...(leftInfo ? { left: leftInfo } : {}),
          ...(rightInfo ? { right: rightInfo } : {}),
        },
        badges,
      };
    }

    case "attachment": {
      const lAsset =
        typeof leftNode?.attrs?.assetId === "string"
          ? leftNode.attrs.assetId
          : undefined;
      const rAsset =
        typeof rightNode?.attrs?.assetId === "string"
          ? rightNode.attrs.assetId
          : undefined;
      const badges: KdocSemanticBadge[] = [];
      if (lAsset && rAsset && lAsset !== rAsset) {
        badges.push({
          category: "resource",
          label: `附件资源：${lAsset} → ${rAsset}`,
          before: lAsset,
          after: rAsset,
        });
      }
      return {
        detail: {
          kind: "attachment",
          ...(leftNode?.attrs
            ? { leftAttrs: leftNode.attrs as Record<string, unknown> }
            : {}),
          ...(rightNode?.attrs
            ? { rightAttrs: rightNode.attrs as Record<string, unknown> }
            : {}),
        },
        badges,
      };
    }

    case "snippetRef": {
      const lSnippet =
        typeof leftNode?.attrs?.snippetId === "string"
          ? leftNode.attrs.snippetId
          : undefined;
      const rSnippet =
        typeof rightNode?.attrs?.snippetId === "string"
          ? rightNode.attrs.snippetId
          : undefined;
      const lRev =
        typeof leftNode?.attrs?.revision === "number"
          ? leftNode.attrs.revision
          : undefined;
      const rRev =
        typeof rightNode?.attrs?.revision === "number"
          ? rightNode.attrs.revision
          : undefined;
      const badges: KdocSemanticBadge[] = [];
      if (leftNode && rightNode) {
        if (lSnippet !== rSnippet) {
          badges.push({
            category: "resource",
            label: `引用片段：${lSnippet ?? ""} (#${lRev ?? "?"}) → ${rSnippet ?? ""} (#${rRev ?? "?"})`,
            before: lSnippet,
            after: rSnippet,
          });
        } else if (lRev !== rRev) {
          badges.push({
            category: "resource",
            label: `修订：#${lRev ?? "?"} → #${rRev ?? "?"}`,
            before: `#${lRev ?? "?"}`,
            after: `#${rRev ?? "?"}`,
          });
        }
      }
      return {
        detail: {
          kind: "snippetRef",
          ...(leftNode?.attrs
            ? { leftAttrs: leftNode.attrs as Record<string, unknown> }
            : {}),
          ...(rightNode?.attrs
            ? { rightAttrs: rightNode.attrs as Record<string, unknown> }
            : {}),
        },
        badges,
      };
    }

    case "documentRef": {
      const lDoc =
        typeof leftNode?.attrs?.documentId === "string"
          ? leftNode.attrs.documentId
          : undefined;
      const rDoc =
        typeof rightNode?.attrs?.documentId === "string"
          ? rightNode.attrs.documentId
          : undefined;
      const lBlk =
        typeof leftNode?.attrs?.blockId === "string"
          ? leftNode.attrs.blockId
          : undefined;
      const rBlk =
        typeof rightNode?.attrs?.blockId === "string"
          ? rightNode.attrs.blockId
          : undefined;
      const badges: KdocSemanticBadge[] = [];
      if (leftNode && rightNode) {
        if (lDoc !== rDoc) {
          badges.push({
            category: "resource",
            label: `目标文档：${lDoc ?? ""} → ${rDoc ?? ""}`,
            before: lDoc,
            after: rDoc,
          });
        }
        if (lBlk !== rBlk) {
          const before = lBlk ?? "整篇";
          const after = rBlk ?? "整篇";
          badges.push({
            category: "resource",
            label: `锚点：${before} → ${after}`,
            before,
            after,
          });
        }
      }
      return {
        detail: {
          kind: "documentRef",
          ...(leftNode?.attrs
            ? { leftAttrs: leftNode.attrs as Record<string, unknown> }
            : {}),
          ...(rightNode?.attrs
            ? { rightAttrs: rightNode.attrs as Record<string, unknown> }
            : {}),
        },
        badges,
      };
    }

    case "documentInclude": {
      const lDoc =
        typeof leftNode?.attrs?.documentId === "string"
          ? leftNode.attrs.documentId
          : undefined;
      const rDoc =
        typeof rightNode?.attrs?.documentId === "string"
          ? rightNode.attrs.documentId
          : undefined;
      const lBlk =
        typeof leftNode?.attrs?.blockId === "string"
          ? leftNode.attrs.blockId
          : undefined;
      const rBlk =
        typeof rightNode?.attrs?.blockId === "string"
          ? rightNode.attrs.blockId
          : undefined;
      const lRev =
        typeof leftNode?.attrs?.revision === "number"
          ? leftNode.attrs.revision
          : undefined;
      const rRev =
        typeof rightNode?.attrs?.revision === "number"
          ? rightNode.attrs.revision
          : undefined;
      const lOffset =
        typeof leftNode?.attrs?.headingOffset === "number"
          ? leftNode.attrs.headingOffset
          : 0;
      const rOffset =
        typeof rightNode?.attrs?.headingOffset === "number"
          ? rightNode.attrs.headingOffset
          : 0;
      const badges: KdocSemanticBadge[] = [];
      if (leftNode && rightNode) {
        if (lDoc !== rDoc) {
          badges.push({
            category: "resource",
            label: `目标文档：${lDoc ?? ""} → ${rDoc ?? ""}`,
            before: lDoc,
            after: rDoc,
          });
        }
        if (lBlk !== rBlk) {
          const before = lBlk ?? "整篇";
          const after = rBlk ?? "整篇";
          badges.push({
            category: "resource",
            label: `锚点：${before} → ${after}`,
            before,
            after,
          });
        }
        if (lRev !== rRev) {
          const before = lRev !== undefined ? `#${lRev}` : "Live";
          const after = rRev !== undefined ? `#${rRev}` : "Live";
          badges.push({
            category: "resource",
            label: `修订：${before} → ${after}`,
            before,
            after,
          });
        }
        if (lOffset !== rOffset) {
          badges.push({
            category: "attribute",
            label: `标题偏移：+${lOffset} → +${rOffset}`,
            before: `+${lOffset}`,
            after: `+${rOffset}`,
          });
        }
      }
      return {
        detail: {
          kind: "documentInclude",
          ...(leftNode?.attrs
            ? { leftAttrs: leftNode.attrs as Record<string, unknown> }
            : {}),
          ...(rightNode?.attrs
            ? { rightAttrs: rightNode.attrs as Record<string, unknown> }
            : {}),
        },
        badges,
      };
    }

    case "apiRef": {
      const lApi =
        typeof leftNode?.attrs?.apiDefinitionId === "string"
          ? leftNode.attrs.apiDefinitionId
          : undefined;
      const rApi =
        typeof rightNode?.attrs?.apiDefinitionId === "string"
          ? rightNode.attrs.apiDefinitionId
          : undefined;
      const lOp =
        typeof leftNode?.attrs?.operationId === "string"
          ? leftNode.attrs.operationId
          : undefined;
      const rOp =
        typeof rightNode?.attrs?.operationId === "string"
          ? rightNode.attrs.operationId
          : undefined;
      const badges: KdocSemanticBadge[] = [];
      if (leftNode && rightNode) {
        if (lApi !== rApi) {
          badges.push({
            category: "resource",
            label: `API 定义：${lApi ?? ""} → ${rApi ?? ""}`,
            before: lApi,
            after: rApi,
          });
        }
        if (lOp !== rOp) {
          const before = lOp ?? "默认";
          const after = rOp ?? "默认";
          badges.push({
            category: "resource",
            label: `操作：${before} → ${after}`,
            before,
            after,
          });
        }
      }
      return {
        detail: {
          kind: "apiRef",
          ...(leftNode?.attrs
            ? { leftAttrs: leftNode.attrs as Record<string, unknown> }
            : {}),
          ...(rightNode?.attrs
            ? { rightAttrs: rightNode.attrs as Record<string, unknown> }
            : {}),
        },
        badges,
      };
    }

    case "embed": {
      const lProv =
        typeof leftNode?.attrs?.provider === "string"
          ? leftNode.attrs.provider
          : undefined;
      const rProv =
        typeof rightNode?.attrs?.provider === "string"
          ? rightNode.attrs.provider
          : undefined;
      const lRes =
        typeof leftNode?.attrs?.resourceId === "string"
          ? leftNode.attrs.resourceId
          : undefined;
      const rRes =
        typeof rightNode?.attrs?.resourceId === "string"
          ? rightNode.attrs.resourceId
          : undefined;
      const badges: KdocSemanticBadge[] = [];
      if (leftNode && rightNode) {
        if (lProv !== rProv) {
          const before = (lProv && EMBED_PROVIDER_LABELS[lProv]) ?? lProv ?? "";
          const after = (rProv && EMBED_PROVIDER_LABELS[rProv]) ?? rProv ?? "";
          badges.push({
            category: "resource",
            label: `嵌入来源：${before} → ${after}`,
            before,
            after,
          });
        }
        if (lRes !== rRes) {
          badges.push({
            category: "resource",
            label: `资源 ID：${lRes ?? ""} → ${rRes ?? ""}`,
            before: lRes,
            after: rRes,
          });
        }
      }
      return {
        detail: {
          kind: "embed",
          ...(leftNode?.attrs
            ? { leftAttrs: leftNode.attrs as Record<string, unknown> }
            : {}),
          ...(rightNode?.attrs
            ? { rightAttrs: rightNode.attrs as Record<string, unknown> }
            : {}),
        },
        badges,
      };
    }

    case "mathBlock": {
      const lLatex =
        typeof leftNode?.attrs?.latex === "string" ? leftNode.attrs.latex : "";
      const rLatex =
        typeof rightNode?.attrs?.latex === "string"
          ? rightNode.attrs.latex
          : "";
      const lAlign =
        typeof leftNode?.attrs?.align === "string"
          ? leftNode.attrs.align
          : "center";
      const rAlign =
        typeof rightNode?.attrs?.align === "string"
          ? rightNode.attrs.align
          : "center";
      const badges: KdocSemanticBadge[] = [];
      if (leftNode && rightNode) {
        if (lLatex !== rLatex) {
          badges.push({
            category: "attribute",
            label: "公式源码变更",
            before: lLatex,
            after: rLatex,
          });
        }
        if (lAlign !== rAlign) {
          badges.push({
            category: "layout",
            label: `对齐：${lAlign} → ${rAlign}`,
            before: lAlign,
            after: rAlign,
          });
        }
      }
      return {
        detail: {
          kind: "mathBlock",
          ...(leftNode?.attrs
            ? { leftAttrs: leftNode.attrs as Record<string, unknown> }
            : {}),
          ...(rightNode?.attrs
            ? { rightAttrs: rightNode.attrs as Record<string, unknown> }
            : {}),
        },
        badges,
      };
    }

    case "divider":
    case "horizontalRule":
      return {
        detail: { kind: "divider" },
        badges: [],
      };

    default: {
      const children =
        leftNode?.content?.length || rightNode?.content?.length
          ? diffBlockList(
              leftNode?.content ?? [],
              rightNode?.content ?? [],
              {
                ...options,
                collapseUnchanged: false,
              },
              headingNumbers,
            )
          : undefined;
      const badges: KdocSemanticBadge[] = [];
      if (leftNode && rightNode) {
        const lAttrs = (leftNode.attrs ?? {}) as Record<string, unknown>;
        const rAttrs = (rightNode.attrs ?? {}) as Record<string, unknown>;
        const keys = new Set([...Object.keys(lAttrs), ...Object.keys(rAttrs)]);
        for (const k of [...keys].sort()) {
          if (k === "id") continue;
          if (stable(lAttrs[k]) !== stable(rAttrs[k])) {
            badges.push({
              category: "attribute",
              label: `${k}：${String(lAttrs[k] ?? "无")} → ${String(rAttrs[k] ?? "无")}`,
              before: String(lAttrs[k] ?? "无"),
              after: String(rAttrs[k] ?? "无"),
            });
          }
        }
      }
      return {
        detail: {
          kind: "unknown",
          ...(leftNode?.attrs
            ? { leftAttrs: leftNode.attrs as Record<string, unknown> }
            : {}),
          ...(rightNode?.attrs
            ? { rightAttrs: rightNode.attrs as Record<string, unknown> }
            : {}),
          ...(children ? { children } : {}),
        },
        badges,
      };
    }
  }
}

function isDetailChanged(detail: KdocBlockDiffDetail): boolean {
  switch (detail.kind) {
    case "text":
      return detail.textChanged || detail.formatOnlyChanged;
    case "table":
      return (
        detail.layoutRebuilt ||
        detail.badges.length > 0 ||
        detail.stats.rowsAdded > 0 ||
        detail.stats.rowsRemoved > 0 ||
        detail.stats.rowsModified > 0 ||
        detail.stats.colsAdded > 0 ||
        detail.stats.colsRemoved > 0
      );
    case "codeBlock":
      return (
        detail.languageChanged ||
        detail.stats.added > 0 ||
        detail.stats.removed > 0
      );
    case "mermaidBlock":
      return (
        detail.alignChanged ||
        detail.stats.added > 0 ||
        detail.stats.removed > 0
      );
    case "list":
      return (
        detail.startChanged ||
        detail.items.some((item) => item.status !== "unchanged")
      );
    case "container":
      return (
        detail.defaultOpen &&
        (detail.containerType === "details"
          ? true
          : detail.children.some((c) => c.status !== "unchanged"))
      );
    case "tabs":
      return detail.changedTabIndices.length > 0;
    case "columns":
      return (
        detail.gapChanged ||
        detail.columns.some((col) => col.status !== "unchanged")
      );
    case "image":
      return Boolean(
        detail.left &&
        detail.right &&
        (detail.assetIdChanged ||
          detail.srcChanged ||
          detail.left.altTextMode !== detail.right.altTextMode ||
          detail.left.altText !== detail.right.altText ||
          detail.left.width !== detail.right.width ||
          detail.left.height !== detail.right.height ||
          detail.left.align !== detail.right.align),
      );
    case "drawingBlock":
      return Boolean(
        detail.left &&
        detail.right &&
        (detail.drawingIdChanged ||
          detail.versionChanged ||
          detail.titleChanged ||
          detail.widthChanged ||
          detail.alignChanged),
      );
    default:
      return false;
  }
}

function diffBlockList(
  left: readonly JSONContent[],
  right: readonly JSONContent[],
  options: ResolvedOptions,
  headingNumbers?: HeadingNumberMaps,
): KdocBlockDiff[] {
  const slots = alignSequence(left, right, options);
  const usedAnchors = new Set<string>();

  return slots.map((slot, idx) => {
    const leftNode = slot.leftIndex !== null ? left[slot.leftIndex] : undefined;
    const rightNode =
      slot.rightIndex !== null ? right[slot.rightIndex] : undefined;
    const blockId = extractBlockId(rightNode) ?? extractBlockId(leftNode);
    const type = String(rightNode?.type ?? leftNode?.type ?? "unknown");
    const key = blockId ?? `#${idx}:${type}`;

    let anchorId = blockId ? `blk-${blockId}` : `slot-${idx}-${type}`;
    if (usedAnchors.has(anchorId)) {
      anchorId = `${anchorId}-${idx}`;
    }
    usedAnchors.add(anchorId);

    const { detail, badges } = buildBlockDetail(
      leftNode,
      rightNode,
      options,
      headingNumbers,
    );

    let status: KdocBlockDiffStatus;
    if (slot.kind === "removed") {
      status = "removed";
    } else if (slot.kind === "added") {
      status = "added";
    } else {
      const contentModified =
        badges.length > 0 ||
        isDetailChanged(detail) ||
        canonicalStableWithoutId(leftNode) !==
          canonicalStableWithoutId(rightNode);
      if (slot.moved) {
        status = contentModified ? "moved_and_modified" : "moved";
      } else {
        status = contentModified ? "modified" : "unchanged";
      }
      if (slot.matchedBy === "similarity" && contentModified) {
        badges.unshift({
          category: "structure",
          label: "重写配对",
        });
      }
    }

    if (status === "moved" || status === "moved_and_modified") {
      badges.push({
        category: "layout",
        label: "顺序已移动",
      });
    }

    const activeNode = rightNode ?? leftNode;
    const headingLevel =
      type === "heading"
        ? Math.min(6, Math.max(1, Number(activeNode?.attrs?.level) || 2))
        : undefined;

    return {
      anchorId,
      blockId,
      key,
      type,
      ...(leftNode?.type ? { leftType: String(leftNode.type) } : {}),
      ...(rightNode?.type ? { rightType: String(rightNode.type) } : {}),
      status,
      matchedBy: slot.matchedBy,
      ...(slot.similarityScore !== undefined
        ? { similarityScore: slot.similarityScore }
        : {}),
      leftIndex: slot.leftIndex,
      rightIndex: slot.rightIndex,
      ...(status === "moved" || status === "moved_and_modified"
        ? {
            movedFromIndex: slot.leftIndex ?? undefined,
            movedToIndex: slot.rightIndex ?? undefined,
          }
        : {}),
      ...(headingLevel !== undefined ? { headingLevel } : {}),
      visibilityReason: status === "unchanged" ? "expanded" : "changed",
      collapsedByDefault: false,
      badges,
      detail,
      ...(leftNode ? { left: leftNode } : {}),
      ...(rightNode ? { right: rightNode } : {}),
    };
  });
}

function applyCollapseAndAnchorProtection(
  blocks: KdocBlockDiff[],
  options: ResolvedOptions,
): { segments: KdocDiffTimelineSegment[]; collapsedCount: number } {
  if (blocks.length === 0) {
    return { segments: [], collapsedCount: 0 };
  }

  if (!options.collapseUnchanged) {
    for (const block of blocks) {
      block.collapsedByDefault = false;
      block.visibilityReason =
        block.status === "unchanged" ? "expanded" : "changed";
    }
    return {
      segments: blocks.map((block) => ({ kind: "block", block })),
      collapsedCount: 0,
    };
  }

  const visible = new Array<boolean>(blocks.length).fill(false);
  const reasons = new Array<KdocBlockDiff["visibilityReason"]>(
    blocks.length,
  ).fill("collapsed");

  // 1. Mark all changed blocks and protect all ancestor headings (H1..H6, esp. H1..H3).
  const headingStack: Array<{ index: number; level: number }> = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (
      block.type === "heading" &&
      block.headingLevel !== undefined &&
      block.status !== "removed"
    ) {
      while (
        headingStack.length > 0 &&
        headingStack[headingStack.length - 1].level >= block.headingLevel
      ) {
        headingStack.pop();
      }
      headingStack.push({ index: i, level: block.headingLevel });
    }
    if (block.status !== "unchanged") {
      visible[i] = true;
      reasons[i] = "changed";
      for (const ancestor of headingStack) {
        if (!visible[ancestor.index]) {
          visible[ancestor.index] = true;
          reasons[ancestor.index] = "ancestor_heading";
        }
      }
    }
  }

  // 2. Preserve contextRadius blocks around every changed block.
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].status === "unchanged") continue;
    const start = Math.max(0, i - options.contextRadius);
    const end = Math.min(blocks.length - 1, i + options.contextRadius);
    for (let k = start; k <= end; k += 1) {
      if (!visible[k]) {
        visible[k] = true;
        reasons[k] = "context";
      }
    }
  }

  // 3. Group contiguous invisible runs; single isolated gap stays visible, >= 2 collapses.
  const segments: KdocDiffTimelineSegment[] = [];
  let collapsedCount = 0;
  let groupSeq = 0;
  let i = 0;

  while (i < blocks.length) {
    if (visible[i]) {
      blocks[i].collapsedByDefault = false;
      blocks[i].visibilityReason = reasons[i];
      segments.push({ kind: "block", block: blocks[i] });
      i += 1;
      continue;
    }

    const start = i;
    while (i < blocks.length && !visible[i]) {
      i += 1;
    }
    const run = blocks.slice(start, i);
    if (run.length < 2) {
      for (const single of run) {
        single.collapsedByDefault = false;
        single.visibilityReason = "single_gap";
        segments.push({ kind: "block", block: single });
      }
      continue;
    }

    groupSeq += 1;
    const groupId = `ctx-fold-${groupSeq}`;
    for (const item of run) {
      item.collapsedByDefault = true;
      item.visibilityReason = "collapsed";
      item.collapseGroupId = groupId;
    }
    collapsedCount += run.length;
    segments.push({
      kind: "collapsed",
      id: groupId,
      count: run.length,
      blocks: run,
    });
  }

  return { segments, collapsedCount };
}

function buildDiffOutline(
  blocks: readonly KdocBlockDiff[],
): KdocDiffOutlineItem[] {
  const outline: KdocDiffOutlineItem[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (
      block.type !== "heading" ||
      block.headingLevel === undefined ||
      block.headingLevel < 1 ||
      block.headingLevel > 3
    ) {
      continue;
    }
    const level = block.headingLevel as 1 | 2 | 3;
    const headingNum =
      block.detail.kind === "text"
        ? (block.detail.rightHeadingNumber ?? block.detail.leftHeadingNumber)
        : undefined;
    const baseText =
      block.detail.kind === "text"
        ? block.detail.rightPlainText ||
          block.detail.leftPlainText ||
          "（空标题）"
        : nodeReadableText(block.right ?? block.left) || "（空标题）";
    const text = headingNum ? `${headingNum} ${baseText}` : baseText;

    const summary = { added: 0, modified: 0, removed: 0, moved: 0 };
    const countStatus = (s: KdocBlockDiffStatus) => {
      if (s === "added") summary.added += 1;
      else if (s === "removed") summary.removed += 1;
      else if (s === "moved") summary.moved += 1;
      else if (s === "modified" || s === "moved_and_modified")
        summary.modified += 1;
    };

    countStatus(block.status);
    for (let j = i + 1; j < blocks.length; j += 1) {
      const next = blocks[j];
      if (
        next.type === "heading" &&
        next.headingLevel !== undefined &&
        next.headingLevel <= level &&
        next.status !== "removed"
      ) {
        break;
      }
      countStatus(next.status);
    }

    const changeCount =
      summary.added + summary.modified + summary.removed + summary.moved;
    let dominantChange: KdocDiffOutlineItem["dominantChange"] = null;
    if (changeCount > 0) {
      if (summary.modified > 0) dominantChange = "modified";
      else if (summary.added > 0 && summary.removed === 0)
        dominantChange = "added";
      else if (summary.removed > 0 && summary.added === 0)
        dominantChange = "removed";
      else if (summary.added > 0 && summary.removed > 0)
        dominantChange = "modified";
      else dominantChange = "moved";
    }

    outline.push({
      id: `toc-${block.anchorId}`,
      blockAnchorId: block.anchorId,
      blockId: block.blockId,
      level,
      text,
      status: block.status,
      hasChanges: changeCount > 0,
      changeCount,
      dominantChange,
      changeSummary: summary,
      ...(block.collapseGroupId
        ? { collapseGroupId: block.collapseGroupId }
        : {}),
    });
  }
  return outline;
}

/**
 * 构建完整结构化 KDoc 文档差异模型：
 * - 两阶段匹配（稳定 ID + 局部窗口中英文 bigram Dice 相似度二次配对）
 * - LCS 保序合并（删除块留在原章节上下文）
 * - 默认折叠未变更块并强制保留变更祖先 H1～H3 章节标题
 * - 全 19 类 KDoc 块与 inline marks 递归语义 Diff
 */
export function buildKdocDocumentDiff(
  left: JSONContent | readonly JSONContent[] | null | undefined,
  right: JSONContent | readonly JSONContent[] | null | undefined,
  options?: KdocDocumentDiffOptions,
): KdocDocumentDiffResult {
  const resolved = resolveOptions(options);
  const leftBlocks = extractBlocksInput(left);
  const rightBlocks = extractBlocksInput(right);
  const headingNumbers: HeadingNumberMaps = {
    left: computeHeadingNumbers(leftBlocks as readonly KDocNode[]),
    right: computeHeadingNumbers(rightBlocks as readonly KDocNode[]),
  };
  const blocks = diffBlockList(
    leftBlocks,
    rightBlocks,
    resolved,
    headingNumbers,
  );
  const { segments, collapsedCount } = applyCollapseAndAnchorProtection(
    blocks,
    resolved,
  );
  const outline = buildDiffOutline(blocks);

  const changedBlockIds: string[] = [];
  let unchanged = 0;
  let added = 0;
  let removed = 0;
  let modified = 0;
  let moved = 0;
  let similarityMatched = 0;

  for (const block of blocks) {
    if (block.matchedBy === "similarity") similarityMatched += 1;
    if (block.status === "unchanged") {
      unchanged += 1;
      continue;
    }
    changedBlockIds.push(block.anchorId);
    if (block.status === "added") added += 1;
    else if (block.status === "removed") removed += 1;
    else if (block.status === "moved") moved += 1;
    else modified += 1;
  }

  return {
    blocks,
    segments,
    outline,
    changedBlockIds,
    stats: {
      total: blocks.length,
      unchanged,
      added,
      removed,
      modified,
      moved,
      similarityMatched,
      collapsedBlocks: collapsedCount,
    },
  };
}

const STATIC_BLOCK_OPTIONS = resolveOptions({ collapseUnchanged: false });

/**
 * Build an "unchanged" block diff directly from one node, without running the
 * document-level alignment pipeline. Table-cell nested blocks are identical on
 * both sides by construction; routing them through `buildKdocDocumentDiff`
 * for every cell made 200×200 table diffs quadratic for no semantic gain.
 */
export function buildStaticBlockDiff(
  node: JSONContent,
  index = 0,
): KdocBlockDiff {
  const options = STATIC_BLOCK_OPTIONS;
  const { detail, badges } = buildBlockDetail(node, node, options);
  const id = typeof node.attrs?.id === "string" ? node.attrs.id : "";
  return {
    anchorId: id
      ? `blk-${id}`
      : `slot-${index}-${String(node.type ?? "block")}`,
    blockId: id || null,
    key: blockKey(node, index),
    type: String(node.type ?? "unknown"),
    status: "unchanged",
    matchedBy: id ? "id" : "similarity",
    leftIndex: index,
    rightIndex: index,
    visibilityReason: "context",
    collapsedByDefault: false,
    badges,
    detail,
    left: node,
    right: node,
  };
}
