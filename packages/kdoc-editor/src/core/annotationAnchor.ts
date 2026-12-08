// 纯外置批注双因子锚定引擎与三级重定位算法（ADR-062 D1 / P2-T117）。
// 全程只读取 ProseMirror 文档树，绝不写入 KDoc JSON、不修改节点属性、不产生编辑器事务。
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, type Selection } from "@tiptap/pm/state";

export const ANNOTATION_MAX_EXACT_TEXT_LENGTH = 1000;
export const ANNOTATION_CONTEXT_WINDOW_LENGTH = 64;
export const ANNOTATION_BLOCK_EXCERPT_MAX_LENGTH = 200;

export type AnnotationThreadStatus = "open" | "resolved";

export interface AnnotationTextRangeAnchor {
  kind: "text_range";
  startBlockId: string;
  endBlockId: string;
  exactText: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
}

export interface AnnotationBlockAnchor {
  kind: "block";
  blockId: string;
  blockType: string;
  excerpt: string;
}

export type AnnotationAnchor =
  AnnotationTextRangeAnchor | AnnotationBlockAnchor;

export type AnnotationAnchorContextSource = "working_copy" | "revision";

export interface AnnotationAnchorContext {
  source: AnnotationAnchorContextSource;
  revisionNumber?: number | null;
}

export interface AnnotationThreadInput {
  threadId: string;
  status: AnnotationThreadStatus;
  anchor: AnnotationAnchor;
}

export interface AnnotationHighlightRange {
  blockId: string;
  from: number;
  to: number;
  kind: "text_range" | "block";
}

export type ResolvedAnnotationState = "anchored" | "detached";
export type ResolvedAnnotationTier = "block" | "L1" | "L2" | "L3";

export interface ResolvedAnnotationAnchor<
  T extends AnnotationThreadInput = AnnotationThreadInput,
> {
  thread: T;
  threadId: string;
  status: AnnotationThreadStatus;
  anchor: AnnotationAnchor;
  resolvedState: ResolvedAnnotationState;
  tier: ResolvedAnnotationTier;
  ranges: AnnotationHighlightRange[];
  /** 文档内最早出现位置的 ProseMirror 坐标；失锚时为 Infinity。 */
  documentOrder: number;
}

export interface ExtractAnnotationAnchorOptions {
  /** 允许的最大划词长度（UTF-16 码元，默认 1000）。 */
  maxExactTextLength?: number;
  /** 超出上限时的处理方式："reject"（默认，拒绝并返回提示）或 "truncate"（安全裁剪）。 */
  overflowMode?: "reject" | "truncate";
}

export type ExtractAnnotationAnchorFailureReason =
  | "empty_selection"
  | "no_block_id"
  | "exceeds_max_length"
  | "unsupported_selection";

export interface ExtractAnnotationAnchorResult {
  ok: boolean;
  anchor: AnnotationAnchor | null;
  truncated: boolean;
  exceededMaxLength: boolean;
  exactTextLength: number;
  reason?: ExtractAnnotationAnchorFailureReason;
  message?: string;
}

const ATOM_OR_WHOLE_BLOCK_TYPES = new Set([
  "image",
  "attachment",
  "codeBlock",
  "table",
  "mathBlock",
  "mermaidBlock",
  "drawingBlock",
  "embed",
  "snippetRef",
  "documentRef",
  "apiRef",
  "callout",
  "horizontalRule",
  "divider",
]);

interface InlineSegment {
  pmFrom: number;
  pmTo: number;
  textStart: number;
  textEnd: number;
  isText: boolean;
}

interface IndexedTextBlock {
  index: number;
  blockId: string;
  blockType: string;
  pos: number;
  nodeSize: number;
  contentStart: number;
  contentEnd: number;
  text: string;
  segments: InlineSegment[];
  pmPosToOffset: (pmPos: number) => number;
  offsetToPmPos: (offset: number, side: "start" | "end") => number;
}

interface IndexedBlock {
  blockId: string;
  blockType: string;
  pos: number;
  nodeSize: number;
  node: ProseMirrorNode;
}

interface DocumentBlockIndex {
  blocksById: Map<string, IndexedBlock>;
  textBlocks: IndexedTextBlock[];
  textBlockById: Map<string, IndexedTextBlock>;
}

/** 将 Tiptap 节点类型名规范化为 KDoc 块名（horizontalRule -> divider）。 */
export function normalizeAnnotationBlockType(nodeTypeName: string): string {
  return nodeTypeName === "horizontalRule" ? "divider" : nodeTypeName;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** 按 UTF-16 码元上限安全截取头部，避免拆断代理对。 */
export function sliceUtf16Head(text: string, maxLength: number): string {
  if (maxLength <= 0) return "";
  if (text.length <= maxLength) return text;
  let end = maxLength;
  if (
    end > 0 &&
    isHighSurrogate(text.charCodeAt(end - 1)) &&
    isLowSurrogate(text.charCodeAt(end))
  ) {
    end -= 1;
  }
  return text.slice(0, end);
}

/** 按 UTF-16 码元上限安全截取尾部，避免拆断代理对。 */
export function sliceUtf16Tail(text: string, maxLength: number): string {
  if (maxLength <= 0) return "";
  if (text.length <= maxLength) return text;
  let start = text.length - maxLength;
  if (
    start > 0 &&
    isLowSurrogate(text.charCodeAt(start)) &&
    isHighSurrogate(text.charCodeAt(start - 1))
  ) {
    start += 1;
  }
  return text.slice(start);
}

function inlineNodeText(child: ProseMirrorNode): string {
  if (child.isText) return child.text ?? "";
  if (child.type.name === "hardBreak") return "\n";
  if (child.type.name === "mention") return "@";
  if (child.type.name === "inlineMath") {
    const latex =
      typeof child.attrs?.latex === "string" ? child.attrs.latex : "";
    return latex ? `$${latex}$` : "$...$";
  }
  return child.textContent || "\uFFFC";
}

function buildTextBlockEntry(
  node: ProseMirrorNode,
  pos: number,
  index: number,
  blockId: string,
): IndexedTextBlock {
  const contentStart = pos + 1;
  const contentEnd = pos + node.nodeSize - 1;
  const segments: InlineSegment[] = [];
  let text = "";

  node.forEach((child, offset) => {
    const pmFrom = contentStart + offset;
    const pmTo = pmFrom + child.nodeSize;
    const piece = inlineNodeText(child);
    const textStart = text.length;
    text += piece;
    const textEnd = text.length;
    segments.push({
      pmFrom,
      pmTo,
      textStart,
      textEnd,
      isText: child.isText,
    });
  });

  const pmPosToOffset = (pmPos: number): number => {
    if (pmPos <= contentStart) return 0;
    if (pmPos >= contentEnd) return text.length;
    for (const seg of segments) {
      if (pmPos <= seg.pmFrom) return seg.textStart;
      if (pmPos < seg.pmTo) {
        if (seg.isText) return seg.textStart + (pmPos - seg.pmFrom);
        return seg.textStart;
      }
      if (pmPos === seg.pmTo) return seg.textEnd;
    }
    return text.length;
  };

  const offsetToPmPos = (offset: number, side: "start" | "end"): number => {
    const clamped = Math.max(0, Math.min(text.length, offset));
    if (clamped === 0) return contentStart;
    if (clamped === text.length) return contentEnd;
    for (const seg of segments) {
      if (clamped <= seg.textStart) return seg.pmFrom;
      if (clamped < seg.textEnd) {
        if (seg.isText) return seg.pmFrom + (clamped - seg.textStart);
        return side === "start" ? seg.pmFrom : seg.pmTo;
      }
      if (clamped === seg.textEnd) return seg.pmTo;
    }
    return contentEnd;
  };

  return {
    index,
    blockId,
    blockType: node.type.name,
    pos,
    nodeSize: node.nodeSize,
    contentStart,
    contentEnd,
    text,
    segments,
    pmPosToOffset,
    offsetToPmPos,
  };
}

function indexDocumentBlocks(doc: ProseMirrorNode): DocumentBlockIndex {
  const blocksById = new Map<string, IndexedBlock>();
  const textBlocks: IndexedTextBlock[] = [];
  const textBlockById = new Map<string, IndexedTextBlock>();

  doc.descendants((node, pos) => {
    const id = typeof node.attrs?.id === "string" ? node.attrs.id : "";
    if (node.isBlock && id && !blocksById.has(id)) {
      blocksById.set(id, {
        blockId: id,
        blockType: normalizeAnnotationBlockType(node.type.name),
        pos,
        nodeSize: node.nodeSize,
        node,
      });
    }
    if (node.isTextblock) {
      if (id && !textBlockById.has(id)) {
        const entry = buildTextBlockEntry(node, pos, textBlocks.length, id);
        textBlocks.push(entry);
        textBlockById.set(id, entry);
      }
      return false;
    }
    return true;
  });

  return { blocksById, textBlocks, textBlockById };
}

/** 为整块批注提取 0..200 字符只读摘要。 */
export function extractBlockExcerpt(node: ProseMirrorNode): string {
  const name = normalizeAnnotationBlockType(node.type.name);
  const attrs = node.attrs ?? {};
  let raw = "";
  switch (name) {
    case "image":
      raw =
        (typeof attrs.altText === "string" && attrs.altText.trim()) ||
        (typeof attrs.assetId === "string" && attrs.assetId
          ? `图片 ${attrs.assetId}`
          : "图片");
      break;
    case "attachment":
      raw =
        typeof attrs.assetId === "string" && attrs.assetId
          ? `附件 ${attrs.assetId}`
          : "附件";
      break;
    case "codeBlock": {
      const firstLine = node.textContent
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
      if (firstLine) {
        raw = firstLine;
      } else {
        const lang =
          typeof attrs.language === "string" && attrs.language.trim()
            ? attrs.language.trim()
            : "";
        raw = lang ? `代码块 (${lang})` : "代码块";
      }
      break;
    }
    case "table": {
      const cells: string[] = [];
      const firstRow = node.firstChild;
      if (firstRow) {
        firstRow.forEach((cell) => {
          const cellText = cell.textContent.replace(/\s+/g, " ").trim();
          if (cellText) cells.push(cellText);
        });
      }
      raw = cells.length > 0 ? cells.join(" | ") : "表格";
      break;
    }
    case "mathBlock":
      raw = (typeof attrs.latex === "string" && attrs.latex.trim()) || "公式块";
      break;
    case "mermaidBlock": {
      const code = typeof attrs.code === "string" ? attrs.code : "";
      const firstLine = code
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
      raw = firstLine || "Mermaid 图表";
      break;
    }
    case "drawingBlock": {
      const title = typeof attrs.title === "string" ? attrs.title.trim() : "";
      const drawingId =
        typeof attrs.drawingId === "string" ? attrs.drawingId : "";
      const version =
        typeof attrs.version === "number" ? ` v${attrs.version}` : "";
      raw = title
        ? `画板：${title}`
        : drawingId
          ? `画板 ${drawingId}${version}`
          : "画板";
      break;
    }
    case "snippetRef":
      raw =
        typeof attrs.snippetId === "string" && attrs.snippetId
          ? `引用片段 ${attrs.snippetId}`
          : "引用片段";
      break;
    case "documentRef":
      raw =
        typeof attrs.documentId === "string" && attrs.documentId
          ? `文档引用 ${attrs.documentId}`
          : "文档引用";
      break;
    case "apiRef":
      raw =
        (typeof attrs.operationId === "string" && attrs.operationId) ||
        (typeof attrs.apiDefinitionId === "string" && attrs.apiDefinitionId) ||
        "API 引用";
      break;
    case "embed":
      raw =
        (typeof attrs.resourceId === "string" && attrs.resourceId) ||
        (typeof attrs.provider === "string" && attrs.provider) ||
        "嵌入内容";
      break;
    case "callout":
      raw =
        node.textContent.replace(/\s+/g, " ").trim() ||
        `提示块 (${typeof attrs.kind === "string" && attrs.kind ? attrs.kind : "info"})`;
      break;
    case "divider":
      raw = "分割线";
      break;
    default:
      raw = node.textContent.replace(/\s+/g, " ").trim() || name;
      break;
  }
  return sliceUtf16Head(
    raw.replace(/\s+/g, " ").trim(),
    ANNOTATION_BLOCK_EXCERPT_MAX_LENGTH,
  );
}

function buildBlockAnchorFromNode(
  node: ProseMirrorNode,
): AnnotationBlockAnchor {
  return {
    kind: "block",
    blockId: String(node.attrs.id),
    blockType: normalizeAnnotationBlockType(node.type.name),
    excerpt: extractBlockExcerpt(node),
  };
}

/** 基于文档位置或 blockId 提取整块批注锚点（供 BlockRail / 块菜单 / 工具条调用）。 */
export function extractBlockAnnotationAnchor(
  doc: ProseMirrorNode,
  target: number | string,
): ExtractAnnotationAnchorResult {
  let node: ProseMirrorNode | null = null;
  if (typeof target === "string") {
    const index = indexDocumentBlocks(doc);
    node = index.blocksById.get(target)?.node ?? null;
  } else if (
    Number.isInteger(target) &&
    target >= 0 &&
    target < doc.content.size
  ) {
    node = doc.nodeAt(target);
    if (!node) {
      const $pos = doc.resolve(target);
      for (let d = $pos.depth; d >= 1; d -= 1) {
        const candidate = $pos.node(d);
        if (
          candidate.isBlock &&
          typeof candidate.attrs?.id === "string" &&
          candidate.attrs.id
        ) {
          node = candidate;
          break;
        }
      }
    }
  }
  if (!node || !node.isBlock) {
    return {
      ok: false,
      anchor: null,
      truncated: false,
      exceededMaxLength: false,
      exactTextLength: 0,
      reason: "unsupported_selection",
      message: "未找到可批注的目标块",
    };
  }
  if (typeof node.attrs?.id !== "string" || !node.attrs.id) {
    return {
      ok: false,
      anchor: null,
      truncated: false,
      exceededMaxLength: false,
      exactTextLength: 0,
      reason: "no_block_id",
      message: "目标块缺少稳定 blockId",
    };
  }
  return {
    ok: true,
    anchor: buildBlockAnchorFromNode(node),
    truncated: false,
    exceededMaxLength: false,
    exactTextLength: 0,
  };
}

function getPrefixBefore(
  textBlocks: readonly IndexedTextBlock[],
  blockIndex: number,
  offset: number,
  maxLen = ANNOTATION_CONTEXT_WINDOW_LENGTH,
): string {
  let acc = textBlocks[blockIndex]?.text.slice(0, offset) ?? "";
  let idx = blockIndex - 1;
  while (acc.length < maxLen && idx >= 0) {
    acc = `${textBlocks[idx].text}\n${acc}`;
    idx -= 1;
  }
  return sliceUtf16Tail(acc, maxLen);
}

function getSuffixAfter(
  textBlocks: readonly IndexedTextBlock[],
  blockIndex: number,
  offset: number,
  maxLen = ANNOTATION_CONTEXT_WINDOW_LENGTH,
): string {
  let acc = textBlocks[blockIndex]?.text.slice(offset) ?? "";
  let idx = blockIndex + 1;
  while (acc.length < maxLen && idx < textBlocks.length) {
    acc = `${acc}\n${textBlocks[idx].text}`;
    idx += 1;
  }
  return sliceUtf16Head(acc, maxLen);
}

function findSingleAtomBlockInRange(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): ProseMirrorNode | null {
  let matched: ProseMirrorNode | null = null;
  let multiple = false;
  doc.nodesBetween(from, to, (node, pos) => {
    if (multiple) return false;
    if (!node.isBlock) return true;
    const isAtomBlock =
      node.isAtom ||
      ATOM_OR_WHOLE_BLOCK_TYPES.has(
        normalizeAnnotationBlockType(node.type.name),
      );
    if (
      node.isAtom &&
      isAtomBlock &&
      typeof node.attrs?.id === "string" &&
      node.attrs.id &&
      pos >= from &&
      pos + node.nodeSize <= to
    ) {
      if (matched) {
        multiple = true;
        return false;
      }
      matched = node;
      return false;
    }
    return true;
  });
  return multiple ? null : matched;
}

/**
 * 从 ProseMirror 文档选区提取确定性批注锚点（纯函数）。
 * - NodeSelection 选中块或全选仅覆盖非文本原子块 → 构造 `kind: "block"` 锚点；
 * - TextSelection / 跨段选区 → 构造 `kind: "text_range"` 锚点（UTF-16 偏移、64 字符上下文、1000 字符边界）。
 */
export function extractAnnotationAnchorFromSelection(
  doc: ProseMirrorNode,
  selection: Selection | null | undefined,
  options: ExtractAnnotationAnchorOptions = {},
): ExtractAnnotationAnchorResult {
  if (!selection) {
    return {
      ok: false,
      anchor: null,
      truncated: false,
      exceededMaxLength: false,
      exactTextLength: 0,
      reason: "unsupported_selection",
      message: "当前选区不可用于创建批注",
    };
  }

  if (selection instanceof NodeSelection) {
    const node = selection.node;
    if (!node.isBlock) {
      return {
        ok: false,
        anchor: null,
        truncated: false,
        exceededMaxLength: false,
        exactTextLength: 0,
        reason: "unsupported_selection",
        message: "仅支持对文本或块级节点发起批注",
      };
    }
    if (typeof node.attrs?.id !== "string" || !node.attrs.id) {
      return {
        ok: false,
        anchor: null,
        truncated: false,
        exceededMaxLength: false,
        exactTextLength: 0,
        reason: "no_block_id",
        message: "目标块缺少稳定 blockId",
      };
    }
    return {
      ok: true,
      anchor: buildBlockAnchorFromNode(node),
      truncated: false,
      exceededMaxLength: false,
      exactTextLength: 0,
    };
  }

  if (selection.empty) {
    return {
      ok: false,
      anchor: null,
      truncated: false,
      exceededMaxLength: false,
      exactTextLength: 0,
      reason: "empty_selection",
      message: "请先选择需要批注的文本或块",
    };
  }

  const maxExactTextLength =
    options.maxExactTextLength ?? ANNOTATION_MAX_EXACT_TEXT_LENGTH;
  const overflowMode = options.overflowMode ?? "reject";
  const { from, to } = selection;
  const index = indexDocumentBlocks(doc);

  interface SelectedSlice {
    block: IndexedTextBlock;
    startOffset: number;
    endOffset: number;
    text: string;
  }

  const slices: SelectedSlice[] = [];
  for (const tb of index.textBlocks) {
    const overlapsContent = from < tb.contentEnd && to > tb.contentStart;
    const strictlyEnclosesEmpty =
      tb.text.length === 0 && from <= tb.pos && to >= tb.pos + tb.nodeSize;
    if (!overlapsContent && !strictlyEnclosesEmpty) continue;
    const startOffset = overlapsContent
      ? tb.pmPosToOffset(Math.max(from, tb.contentStart))
      : 0;
    const endOffset = overlapsContent
      ? tb.pmPosToOffset(Math.min(to, tb.contentEnd))
      : 0;
    slices.push({
      block: tb,
      startOffset,
      endOffset,
      text: tb.text.slice(startOffset, endOffset),
    });
  }

  if (slices.length === 0) {
    const atomNode = findSingleAtomBlockInRange(doc, from, to);
    if (atomNode) {
      return {
        ok: true,
        anchor: buildBlockAnchorFromNode(atomNode),
        truncated: false,
        exceededMaxLength: false,
        exactTextLength: 0,
      };
    }
    return {
      ok: false,
      anchor: null,
      truncated: false,
      exceededMaxLength: false,
      exactTextLength: 0,
      reason: "empty_selection",
      message: "未选中可锚定的文本或块",
    };
  }

  const fullExactText = slices.map((s) => s.text).join("\n");
  if (fullExactText.length === 0) {
    const atomNode = findSingleAtomBlockInRange(doc, from, to);
    if (atomNode) {
      return {
        ok: true,
        anchor: buildBlockAnchorFromNode(atomNode),
        truncated: false,
        exceededMaxLength: false,
        exactTextLength: 0,
      };
    }
    return {
      ok: false,
      anchor: null,
      truncated: false,
      exceededMaxLength: false,
      exactTextLength: 0,
      reason: "empty_selection",
      message: "请至少选中 1 个字符后再发起批注",
    };
  }

  const exceededMaxLength = fullExactText.length > maxExactTextLength;
  if (exceededMaxLength && overflowMode === "reject") {
    return {
      ok: false,
      anchor: null,
      truncated: false,
      exceededMaxLength: true,
      exactTextLength: fullExactText.length,
      reason: "exceeds_max_length",
      message: `单次划词批注最多支持 ${maxExactTextLength} 个字符`,
    };
  }

  let exactText = fullExactText;
  let endSlice = slices[slices.length - 1];
  let endOffset = endSlice.endOffset;
  let truncated = false;

  if (exceededMaxLength && overflowMode === "truncate") {
    truncated = true;
    exactText = sliceUtf16Head(fullExactText, maxExactTextLength);
    let remaining = exactText.length;
    for (let i = 0; i < slices.length; i += 1) {
      const s = slices[i];
      if (remaining <= s.text.length) {
        endSlice = s;
        endOffset = s.startOffset + remaining;
        break;
      }
      remaining -= s.text.length;
      if (i < slices.length - 1) {
        if (remaining <= 1) {
          // 恰好落在块分隔符上：回退到当前块末尾，不带孤立尾部换行。
          exactText = exactText.slice(0, exactText.length - remaining);
          endSlice = s;
          endOffset = s.endOffset;
          break;
        }
        remaining -= 1;
      }
    }
  }

  const startSlice = slices[0];
  const prefix = getPrefixBefore(
    index.textBlocks,
    startSlice.block.index,
    startSlice.startOffset,
  );
  const suffix = getSuffixAfter(
    index.textBlocks,
    endSlice.block.index,
    endOffset,
  );

  return {
    ok: true,
    anchor: {
      kind: "text_range",
      startBlockId: startSlice.block.blockId,
      endBlockId: endSlice.block.blockId,
      exactText,
      prefix,
      suffix,
      startOffset: startSlice.startOffset,
      endOffset,
    },
    truncated,
    exceededMaxLength,
    exactTextLength: fullExactText.length,
  };
}

function findAllExactOccurrences(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const matches: number[] = [];
  let idx = haystack.indexOf(needle, 0);
  while (idx !== -1) {
    matches.push(idx);
    idx = haystack.indexOf(needle, idx + 1);
  }
  return matches;
}

interface NormalizedTextMapping {
  normalized: string;
  /** 每个归一化字符对应的原字符串起始索引。 */
  startMap: number[];
  /** 每个归一化字符对应的原字符串结束索引（不含）。 */
  endMap: number[];
}

function normalizeWhitespaceWithMap(text: string): NormalizedTextMapping {
  let normalized = "";
  const startMap: number[] = [];
  const endMap: number[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      const start = i;
      while (i < text.length && /\s/.test(text[i])) i += 1;
      normalized += " ";
      startMap.push(start);
      endMap.push(i);
    } else {
      normalized += ch;
      startMap.push(i);
      endMap.push(i + 1);
      i += 1;
    }
  }
  return { normalized, startMap, endMap };
}

function findWhitespaceNormalizedMatches(
  haystack: string,
  needle: string,
): Array<{ start: number; end: number }> {
  const normNeedle = needle.replace(/\s+/g, " ");
  if (normNeedle.trim().length < 2) return [];
  const mapped = normalizeWhitespaceWithMap(haystack);
  const indices = findAllExactOccurrences(mapped.normalized, normNeedle);
  const results: Array<{ start: number; end: number }> = [];
  for (const idx of indices) {
    const endIdx = idx + normNeedle.length - 1;
    if (idx < mapped.startMap.length && endIdx < mapped.endMap.length) {
      results.push({
        start: mapped.startMap[idx],
        end: mapped.endMap[endIdx],
      });
    }
  }
  return results;
}

function scorePrefixSimilarity(actual: string, expected: string): number {
  if (!actual || !expected) return 0;
  const minLen = Math.min(actual.length, expected.length);
  let contiguous = 0;
  while (
    contiguous < minLen &&
    actual.charCodeAt(actual.length - 1 - contiguous) ===
      expected.charCodeAt(expected.length - 1 - contiguous)
  ) {
    contiguous += 1;
  }
  let aligned = 0;
  for (let i = 0; i < minLen; i += 1) {
    if (
      actual.charCodeAt(actual.length - 1 - i) ===
      expected.charCodeAt(expected.length - 1 - i)
    ) {
      aligned += 1;
    }
  }
  let shiftBonus = 0;
  if (contiguous === 0 && expected.length >= 4) {
    const probe = sliceUtf16Tail(expected, Math.min(16, expected.length));
    if (probe.length >= 3 && actual.includes(probe)) {
      shiftBonus = probe.length;
    }
  }
  return contiguous * 3 + aligned + shiftBonus;
}

function scoreSuffixSimilarity(actual: string, expected: string): number {
  if (!actual || !expected) return 0;
  const minLen = Math.min(actual.length, expected.length);
  let contiguous = 0;
  while (
    contiguous < minLen &&
    actual.charCodeAt(contiguous) === expected.charCodeAt(contiguous)
  ) {
    contiguous += 1;
  }
  let aligned = 0;
  for (let i = 0; i < minLen; i += 1) {
    if (actual.charCodeAt(i) === expected.charCodeAt(i)) {
      aligned += 1;
    }
  }
  let shiftBonus = 0;
  if (contiguous === 0 && expected.length >= 4) {
    const probe = sliceUtf16Head(expected, Math.min(16, expected.length));
    if (probe.length >= 3 && actual.includes(probe)) {
      shiftBonus = probe.length;
    }
  }
  return contiguous * 3 + aligned + shiftBonus;
}

interface ScoredCandidate {
  start: number;
  end: number;
  contextScore: number;
  distance: number;
}

function pickBestCandidate(
  candidates: readonly ScoredCandidate[],
): ScoredCandidate | null {
  if (candidates.length === 0) return null;
  let best = candidates[0];
  for (let i = 1; i < candidates.length; i += 1) {
    const cand = candidates[i];
    if (cand.contextScore > best.contextScore) {
      best = cand;
    } else if (
      cand.contextScore === best.contextScore &&
      cand.distance < best.distance
    ) {
      best = cand;
    } else if (
      cand.contextScore === best.contextScore &&
      cand.distance === best.distance &&
      cand.start < best.start
    ) {
      best = cand;
    }
  }
  return best;
}

function buildCrossBlockRanges(
  textBlocks: readonly IndexedTextBlock[],
  startIdx: number,
  startOffset: number,
  endIdx: number,
  endOffset: number,
): AnnotationHighlightRange[] {
  const ranges: AnnotationHighlightRange[] = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const tb = textBlocks[i];
    const localStart = i === startIdx ? startOffset : 0;
    const localEnd = i === endIdx ? endOffset : tb.text.length;
    const pmFrom = tb.offsetToPmPos(localStart, "start");
    const pmTo = tb.offsetToPmPos(localEnd, "end");
    if (pmTo > pmFrom) {
      ranges.push({
        blockId: tb.blockId,
        from: pmFrom,
        to: pmTo,
        kind: "text_range",
      });
    }
  }
  return ranges;
}

function sameBlockPrefixHint(prefix: string): string {
  const nl = prefix.lastIndexOf("\n");
  return nl >= 0 ? prefix.slice(nl + 1) : prefix;
}

function sameBlockSuffixHint(suffix: string): string {
  const nl = suffix.indexOf("\n");
  return nl >= 0 ? suffix.slice(0, nl) : suffix;
}

function findPrefixBoundaryEnds(
  text: string,
  prefixHint: string,
  minLen: number,
): Array<{ end: number; matchLen: number }> {
  if (!prefixHint) return [];
  const maxProbe = Math.min(prefixHint.length, 16);
  const floor = Math.min(prefixHint.length, minLen);
  for (let len = maxProbe; len >= floor; len -= 1) {
    const probe = sliceUtf16Tail(prefixHint, len);
    if (!probe) continue;
    const starts = findAllExactOccurrences(text, probe);
    if (starts.length > 0) {
      return starts.map((s) => ({
        end: s + probe.length,
        matchLen: probe.length,
      }));
    }
  }
  return [];
}

function findSuffixBoundaryStarts(
  text: string,
  suffixHint: string,
  minLen: number,
): Array<{ start: number; matchLen: number }> {
  if (!suffixHint) return [];
  const maxProbe = Math.min(suffixHint.length, 16);
  const floor = Math.min(suffixHint.length, minLen);
  for (let len = maxProbe; len >= floor; len -= 1) {
    const probe = sliceUtf16Head(suffixHint, len);
    if (!probe) continue;
    const starts = findAllExactOccurrences(text, probe);
    if (starts.length > 0) {
      return starts.map((s) => ({ start: s, matchLen: probe.length }));
    }
  }
  return [];
}

function bigramDiceSimilarity(a: string, b: string): number {
  const normA = a.replace(/\s+/g, "");
  const normB = b.replace(/\s+/g, "");
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  if (normA.length < 2 || normB.length < 2) {
    for (const ch of normA) {
      if (normB.includes(ch)) return 0.5;
    }
    return 0;
  }
  const counts = new Map<string, number>();
  for (let i = 0; i < normA.length - 1; i += 1) {
    const bg = normA.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let intersection = 0;
  for (let i = 0; i < normB.length - 1; i += 1) {
    const bg = normB.slice(i, i + 2);
    const c = counts.get(bg) ?? 0;
    if (c > 0) {
      intersection += 1;
      counts.set(bg, c - 1);
    }
  }
  return (2 * intersection) / (normA.length - 1 + (normB.length - 1));
}

function resolveBracketedModifiedTextRange(
  block: IndexedTextBlock,
  anchor: AnnotationTextRangeAnchor,
): { start: number; end: number } | null {
  if (!block.text) return null;
  const pHint = sameBlockPrefixHint(anchor.prefix);
  const sHint = sameBlockSuffixHint(anchor.suffix);

  const pMatches =
    pHint.length >= 2 ? findPrefixBoundaryEnds(block.text, pHint, 4) : [];
  const sMatches =
    sHint.length >= 2 ? findSuffixBoundaryStarts(block.text, sHint, 4) : [];

  // 1) 前后上下文均可定位且中间存在非空修改内容
  if (pMatches.length > 0 && sMatches.length > 0) {
    let best: {
      start: number;
      end: number;
      score: number;
      distance: number;
    } | null = null;
    for (const pm of pMatches) {
      for (const sm of sMatches) {
        if (sm.start <= pm.end) continue;
        const score = pm.matchLen + sm.matchLen;
        const distance =
          Math.abs(pm.end - anchor.startOffset) +
          Math.abs(sm.start - anchor.endOffset);
        if (
          !best ||
          score > best.score ||
          (score === best.score && distance < best.distance)
        ) {
          best = { start: pm.end, end: sm.start, score, distance };
        }
      }
    }
    if (best) return { start: best.start, end: best.end };
  }

  // 2) 起始处无前置文本（位于块首）且后置上下文可定位
  if (anchor.startOffset === 0 && pHint === "" && sHint.length >= 3) {
    const singleSuffix = findSuffixBoundaryStarts(block.text, sHint, 6);
    const valid = singleSuffix
      .filter((sm) => sm.start > 0)
      .sort(
        (a, b) =>
          Math.abs(a.start - anchor.endOffset) -
          Math.abs(b.start - anchor.endOffset),
      );
    if (valid[0]) {
      return { start: 0, end: valid[0].start };
    }
  }

  // 3) 末尾无后置文本（位于块尾）且前置上下文可定位
  if (anchor.suffix === "" && sHint === "" && pHint.length >= 3) {
    const singlePrefix = findPrefixBoundaryEnds(block.text, pHint, 6);
    const valid = singlePrefix
      .filter((pm) => pm.end < block.text.length)
      .sort(
        (a, b) =>
          Math.abs(a.end - anchor.startOffset) -
          Math.abs(b.end - anchor.startOffset),
      );
    if (valid[0]) {
      return { start: valid[0].end, end: block.text.length };
    }
  }

  // 4) 整段无前后缀时（单句整段划词），若原文仅做局部增改（仍有较高字符重叠）保留整段高亮
  if (
    anchor.prefix === "" &&
    anchor.suffix === "" &&
    anchor.startOffset === 0 &&
    bigramDiceSimilarity(block.text, anchor.exactText) >= 0.35
  ) {
    return { start: 0, end: block.text.length };
  }

  return null;
}

function resolveSingleBlockTextRange(
  index: DocumentBlockIndex,
  block: IndexedTextBlock,
  anchor: AnnotationTextRangeAnchor,
): { tier: ResolvedAnnotationTier; ranges: AnnotationHighlightRange[] } | null {
  // L1：块 ID + UTF-16 偏移 + exactText 严格一致
  if (
    anchor.startOffset >= 0 &&
    anchor.endOffset >= anchor.startOffset &&
    anchor.endOffset <= block.text.length &&
    block.text.slice(anchor.startOffset, anchor.endOffset) === anchor.exactText
  ) {
    const pmFrom = block.offsetToPmPos(anchor.startOffset, "start");
    const pmTo = block.offsetToPmPos(anchor.endOffset, "end");
    if (pmTo > pmFrom) {
      return {
        tier: "L1",
        ranges: [
          {
            blockId: block.blockId,
            from: pmFrom,
            to: pmTo,
            kind: "text_range",
          },
        ],
      };
    }
  }

  // L2：同块内上下文滑窗匹配 + 最近偏移消歧
  const exactStarts = findAllExactOccurrences(block.text, anchor.exactText);
  const rawCandidates =
    exactStarts.length > 0
      ? exactStarts.map((start) => ({
          start,
          end: start + anchor.exactText.length,
        }))
      : findWhitespaceNormalizedMatches(block.text, anchor.exactText);

  if (rawCandidates.length === 0) {
    const bracketed = resolveBracketedModifiedTextRange(block, anchor);
    if (!bracketed) return null;
    const pmFrom = block.offsetToPmPos(bracketed.start, "start");
    const pmTo = block.offsetToPmPos(bracketed.end, "end");
    if (pmTo <= pmFrom) return null;
    return {
      tier: "L2",
      ranges: [
        {
          blockId: block.blockId,
          from: pmFrom,
          to: pmTo,
          kind: "text_range",
        },
      ],
    };
  }

  const scored: ScoredCandidate[] = rawCandidates.map(({ start, end }) => {
    const actualPrefix = getPrefixBefore(index.textBlocks, block.index, start);
    const actualSuffix = getSuffixAfter(index.textBlocks, block.index, end);
    const contextScore =
      scorePrefixSimilarity(actualPrefix, anchor.prefix) +
      scoreSuffixSimilarity(actualSuffix, anchor.suffix);
    return {
      start,
      end,
      contextScore,
      distance: Math.abs(start - anchor.startOffset),
    };
  });

  const winner = pickBestCandidate(scored);
  if (!winner) return null;
  const pmFrom = block.offsetToPmPos(winner.start, "start");
  const pmTo = block.offsetToPmPos(winner.end, "end");
  if (pmTo <= pmFrom) return null;
  return {
    tier: "L2",
    ranges: [
      {
        blockId: block.blockId,
        from: pmFrom,
        to: pmTo,
        kind: "text_range",
      },
    ],
  };
}

function resolveCrossBlockTextRange(
  index: DocumentBlockIndex,
  startBlock: IndexedTextBlock,
  endBlock: IndexedTextBlock,
  anchor: AnnotationTextRangeAnchor,
): { tier: ResolvedAnnotationTier; ranges: AnnotationHighlightRange[] } | null {
  if (startBlock.index >= endBlock.index) return null;

  // L1：按文档块序拼接 [startBlock..endBlock] 指定区间
  if (
    anchor.startOffset >= 0 &&
    anchor.startOffset <= startBlock.text.length &&
    anchor.endOffset >= 0 &&
    anchor.endOffset <= endBlock.text.length
  ) {
    const parts: string[] = [];
    for (let i = startBlock.index; i <= endBlock.index; i += 1) {
      const tb = index.textBlocks[i];
      if (i === startBlock.index) {
        parts.push(tb.text.slice(anchor.startOffset));
      } else if (i === endBlock.index) {
        parts.push(tb.text.slice(0, anchor.endOffset));
      } else {
        parts.push(tb.text);
      }
    }
    if (parts.join("\n") === anchor.exactText) {
      const ranges = buildCrossBlockRanges(
        index.textBlocks,
        startBlock.index,
        anchor.startOffset,
        endBlock.index,
        anchor.endOffset,
      );
      if (ranges.length > 0) {
        return { tier: "L1", ranges };
      }
    }
  }

  // L2-a：首尾块完整文本拼接范围内滑窗重匹配（处理段前/段尾编辑引起的偏移飘移）
  const spans: Array<{
    blockIndex: number;
    concatStart: number;
    concatEnd: number;
  }> = [];
  let concatText = "";
  for (let i = startBlock.index; i <= endBlock.index; i += 1) {
    if (i > startBlock.index) concatText += "\n";
    const cStart = concatText.length;
    concatText += index.textBlocks[i].text;
    spans.push({
      blockIndex: i,
      concatStart: cStart,
      concatEnd: concatText.length,
    });
  }

  const mapConcatPos = (
    cPos: number,
  ): { blockIndex: number; offset: number } => {
    for (let i = 0; i < spans.length; i += 1) {
      const sp = spans[i];
      if (cPos <= sp.concatEnd) {
        return {
          blockIndex: sp.blockIndex,
          offset: Math.max(0, cPos - sp.concatStart),
        };
      }
      if (i + 1 < spans.length && cPos < spans[i + 1].concatStart) {
        return {
          blockIndex: sp.blockIndex,
          offset: index.textBlocks[sp.blockIndex].text.length,
        };
      }
    }
    const last = spans[spans.length - 1];
    return {
      blockIndex: last.blockIndex,
      offset: index.textBlocks[last.blockIndex].text.length,
    };
  };

  const concatMatches = findAllExactOccurrences(concatText, anchor.exactText);
  if (concatMatches.length > 0) {
    const scored: Array<
      ScoredCandidate & {
        startLoc: { blockIndex: number; offset: number };
        endLoc: { blockIndex: number; offset: number };
      }
    > = concatMatches.map((mStart) => {
      const mEnd = mStart + anchor.exactText.length;
      const startLoc = mapConcatPos(mStart);
      const endLoc = mapConcatPos(mEnd);
      const actualPrefix = getPrefixBefore(
        index.textBlocks,
        startLoc.blockIndex,
        startLoc.offset,
      );
      const actualSuffix = getSuffixAfter(
        index.textBlocks,
        endLoc.blockIndex,
        endLoc.offset,
      );
      return {
        start: mStart,
        end: mEnd,
        contextScore:
          scorePrefixSimilarity(actualPrefix, anchor.prefix) +
          scoreSuffixSimilarity(actualSuffix, anchor.suffix),
        distance: Math.abs(mStart - anchor.startOffset),
        startLoc,
        endLoc,
      };
    });
    const best = pickBestCandidate(scored) as (typeof scored)[number] | null;
    if (best) {
      const ranges = buildCrossBlockRanges(
        index.textBlocks,
        best.startLoc.blockIndex,
        best.startLoc.offset,
        best.endLoc.blockIndex,
        best.endLoc.offset,
      );
      if (ranges.length > 0) {
        return { tier: "L2", ranges };
      }
    }
  }

  // L2-b：中间段落有增删时，分别在 startBlock 与 endBlock 恢复首尾边界行
  const lines = anchor.exactText.split("\n");
  if (lines.length >= 2) {
    const firstLine = lines[0];
    const lastLine = lines[lines.length - 1];

    let resolvedStartOffset: number | null = null;
    if (firstLine === "") {
      resolvedStartOffset = startBlock.text.length;
    } else {
      const firstMatches = findAllExactOccurrences(startBlock.text, firstLine);
      if (firstMatches.length > 0) {
        const bestFirst = pickBestCandidate(
          firstMatches.map((s) => {
            const actualPrefix = getPrefixBefore(
              index.textBlocks,
              startBlock.index,
              s,
            );
            const reachesEndBonus =
              s + firstLine.length === startBlock.text.length ? 32 : 0;
            return {
              start: s,
              end: s + firstLine.length,
              contextScore:
                scorePrefixSimilarity(actualPrefix, anchor.prefix) +
                reachesEndBonus,
              distance: Math.abs(s - anchor.startOffset),
            };
          }),
        );
        if (bestFirst) resolvedStartOffset = bestFirst.start;
      } else {
        const pHint = sameBlockPrefixHint(anchor.prefix);
        if (pHint.length >= 3) {
          const pMatches = findPrefixBoundaryEnds(startBlock.text, pHint, 4);
          const valid = pMatches
            .filter((pm) => pm.end < startBlock.text.length)
            .sort(
              (a, b) =>
                Math.abs(a.end - anchor.startOffset) -
                Math.abs(b.end - anchor.startOffset),
            );
          if (valid[0]) resolvedStartOffset = valid[0].end;
        } else if (
          anchor.startOffset === 0 &&
          pHint === "" &&
          startBlock.text.length > 0 &&
          bigramDiceSimilarity(startBlock.text, firstLine) >= 0.35
        ) {
          resolvedStartOffset = 0;
        }
      }
    }

    let resolvedEndOffset: number | null = null;
    if (lastLine === "") {
      resolvedEndOffset = 0;
    } else {
      const lastMatches = findAllExactOccurrences(endBlock.text, lastLine);
      if (lastMatches.length > 0) {
        const bestLast = pickBestCandidate(
          lastMatches.map((s) => {
            const endPos = s + lastLine.length;
            const actualSuffix = getSuffixAfter(
              index.textBlocks,
              endBlock.index,
              endPos,
            );
            const startsAtZeroBonus = s === 0 ? 32 : 0;
            return {
              start: s,
              end: endPos,
              contextScore:
                scoreSuffixSimilarity(actualSuffix, anchor.suffix) +
                startsAtZeroBonus,
              distance: s,
            };
          }),
        );
        if (bestLast) resolvedEndOffset = bestLast.end;
      } else {
        const sHint = sameBlockSuffixHint(anchor.suffix);
        if (sHint.length >= 3) {
          const sMatches = findSuffixBoundaryStarts(endBlock.text, sHint, 4);
          const valid = sMatches
            .filter((sm) => sm.start > 0)
            .sort(
              (a, b) =>
                Math.abs(a.start - anchor.endOffset) -
                Math.abs(b.start - anchor.endOffset),
            );
          if (valid[0]) resolvedEndOffset = valid[0].start;
        } else if (
          anchor.suffix === "" &&
          sHint === "" &&
          endBlock.text.length > 0 &&
          bigramDiceSimilarity(endBlock.text, lastLine) >= 0.35
        ) {
          resolvedEndOffset = endBlock.text.length;
        }
      }
    }

    if (resolvedStartOffset !== null && resolvedEndOffset !== null) {
      const ranges = buildCrossBlockRanges(
        index.textBlocks,
        startBlock.index,
        resolvedStartOffset,
        endBlock.index,
        resolvedEndOffset,
      );
      if (ranges.length > 0) {
        return { tier: "L2", ranges };
      }
    }
  }

  return null;
}

/**
 * 三级确定性重定位引擎（纯函数）：
 * - `block`：按 `blockId` 精确匹配整块；
 * - `text_range`：L1 精确偏移 → L2 W3C 上下文滑窗 + 最近偏移消歧 → L3 `detached` 降级；
 * - 输出按正文文档序排列（已锚定在前，失锚线程按输入顺序置于末尾）。
 */
export function resolveAnnotationAnchors<T extends AnnotationThreadInput>(
  doc: ProseMirrorNode,
  threads: readonly T[],
): ResolvedAnnotationAnchor<T>[] {
  if (threads.length === 0) return [];
  const index = indexDocumentBlocks(doc);

  const resolvedWithOrder = threads.map((thread, inputOrder) => {
    const { anchor } = thread;
    if (anchor.kind === "block") {
      const target = index.blocksById.get(anchor.blockId);
      if (target) {
        return {
          inputOrder,
          item: {
            thread,
            threadId: thread.threadId,
            status: thread.status,
            anchor,
            resolvedState: "anchored" as const,
            tier: "block" as const,
            ranges: [
              {
                blockId: target.blockId,
                from: target.pos,
                to: target.pos + target.nodeSize,
                kind: "block" as const,
              },
            ],
            documentOrder: target.pos,
          },
        };
      }
      return {
        inputOrder,
        item: {
          thread,
          threadId: thread.threadId,
          status: thread.status,
          anchor,
          resolvedState: "detached" as const,
          tier: "L3" as const,
          ranges: [],
          documentOrder: Number.POSITIVE_INFINITY,
        },
      };
    }

    // text_range
    const startBlock = index.textBlockById.get(anchor.startBlockId);
    const endBlock = index.textBlockById.get(anchor.endBlockId);
    let match: {
      tier: ResolvedAnnotationTier;
      ranges: AnnotationHighlightRange[];
    } | null = null;

    if (anchor.startBlockId === anchor.endBlockId) {
      if (startBlock) {
        match = resolveSingleBlockTextRange(index, startBlock, anchor);
      }
    } else if (startBlock && endBlock) {
      match = resolveCrossBlockTextRange(index, startBlock, endBlock, anchor);
    }

    if (match && match.ranges.length > 0) {
      return {
        inputOrder,
        item: {
          thread,
          threadId: thread.threadId,
          status: thread.status,
          anchor,
          resolvedState: "anchored" as const,
          tier: match.tier,
          ranges: match.ranges,
          documentOrder: match.ranges[0].from,
        },
      };
    }

    return {
      inputOrder,
      item: {
        thread,
        threadId: thread.threadId,
        status: thread.status,
        anchor,
        resolvedState: "detached" as const,
        tier: "L3" as const,
        ranges: [],
        documentOrder: Number.POSITIVE_INFINITY,
      },
    };
  });

  resolvedWithOrder.sort((a, b) => {
    if (a.item.resolvedState !== b.item.resolvedState) {
      return a.item.resolvedState === "anchored" ? -1 : 1;
    }
    if (a.item.resolvedState === "anchored") {
      if (a.item.documentOrder !== b.item.documentOrder) {
        return a.item.documentOrder - b.item.documentOrder;
      }
      const aTo = a.item.ranges[0]?.to ?? 0;
      const bTo = b.item.ranges[0]?.to ?? 0;
      if (aTo !== bTo) return aTo - bTo;
    }
    return a.inputOrder - b.inputOrder;
  });

  return resolvedWithOrder.map((entry) => entry.item);
}
