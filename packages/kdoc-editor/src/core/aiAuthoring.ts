// 共享行内 AI 写作与选区改写核心逻辑（Document 与 FAQ 共用）。
// 仅消费经后端校验/规范化的 KDoc V1 `kdocPreview`，通过单步 ProseMirror
// transaction 写入编辑器局部草稿，保留单块原有 `blockId` 与周边块 ID 稳定，
// 并支持一次 Ctrl+Z 完整撤销。

import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import {
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import { newBlockId, toKdocInput } from "./extensions.ts";
import { insertRangeAt } from "./insertAnchor.ts";
import { kdocBlockText } from "./diff.ts";

export type KdocAiAction =
  | "draft"
  | "continue"
  | "rewrite"
  | "polish"
  | "expand"
  | "shorten"
  | "tone"
  | "fix_grammar"
  | "translate_selection"
  | "structurize";

export type KdocAiTone = "formal" | "plain" | "technical";

export interface KdocAiAuthoringRequest {
  action: KdocAiAction;
  instruction?: string;
  selectedText?: string;
  selectedKdoc?: Record<string, unknown> | null;
  surroundingContext?: string;
  targetLocale?: string;
  tone?: KdocAiTone;
  useProjectKnowledge?: boolean;
}

export interface KdocAiContextMeta {
  knowledgeRequested: boolean;
  knowledgeAvailable: boolean;
  degradedReason?: string | null;
}

export interface KdocAiStreamHandlers {
  onDelta: (text: string) => void;
  onKdocPreview: (kdocDoc: Record<string, unknown>) => void;
  onCitations?: (citations: Array<Record<string, unknown>>) => void;
  onDone: (meta?: {
    finishReason?: string;
    contextMeta?: KdocAiContextMeta | null;
  }) => void;
  onError: (err: { code?: string; status?: number; message: string }) => void;
}

export interface KdocEditorAiAssistant {
  /** 是否开启 AI 写作（false 或未传入时零 UI 变化）。 */
  enabled: boolean;
  /** 是否临时禁用（如离线、保存阻塞）；仍可通过 disabledReason 说明原因。 */
  disabled?: boolean;
  disabledReason?: string;
  /** 当前文档/FAQ 语言。 */
  locale?: string;
  /** 可选局部翻译目标语言列表。 */
  targetLocales?: readonly { value: string; label: string }[];
  /** 知识库检索是否已启用（阶段 A 为 false 时允许切换并做优雅降级提示）。 */
  knowledgeAssistantEnabled?: boolean;
  /** 宿主提供的真实 SSE 流式执行器。 */
  stream: (
    request: KdocAiAuthoringRequest,
    handlers: KdocAiStreamHandlers,
    signal: AbortSignal,
  ) => Promise<void>;
}

export type AiTriggerMode = "selection" | "block" | "insert";
export type AiApplyMode = "replace" | "insert_below";

export interface CapturedAiAnchor {
  mode: AiTriggerMode;
  from: number;
  to: number;
  /** 被覆盖的顶层块起止范围。 */
  blockPos: number;
  blockEnd: number;
  /** 最后一个被覆盖的顶层块起始 pos，用于插入下方。 */
  lastBlockPos: number;
  blockCount: number;
  sourceBlockId: string | null;
  sourceBlockType: string | null;
  isSingleTextblock: boolean;
  fullBlockSelected: boolean;
  selectedText: string;
  selectedKdoc: Record<string, unknown> | null;
  sourceBlocks: JSONContent[];
  surroundingContext: string;
}

export const KDOC_AI_SELECTION_ACTIONS: readonly {
  action: KdocAiAction;
  label: string;
}[] = [
  { action: "rewrite", label: "改写" },
  { action: "polish", label: "润色" },
  { action: "expand", label: "扩写" },
  { action: "shorten", label: "精简" },
  { action: "tone", label: "调整语气" },
  { action: "fix_grammar", label: "语法纠错" },
  { action: "translate_selection", label: "局部翻译" },
  { action: "structurize", label: "结构化排版" },
  { action: "continue", label: "续写" },
  { action: "draft", label: "起草" },
];

export const KDOC_AI_INSERT_ACTIONS: readonly {
  action: KdocAiAction;
  label: string;
}[] = [
  { action: "draft", label: "按指令起草" },
  { action: "continue", label: "续写下文" },
  { action: "structurize", label: "生成结构化块" },
];

export const KDOC_AI_TONES: readonly { value: KdocAiTone; label: string }[] = [
  { value: "formal", label: "正式" },
  { value: "plain", label: "通俗" },
  { value: "technical", label: "技术文档风" },
];

export const KDOC_AI_STRUCTURIZE_HINTS: readonly {
  kind: string;
  label: string;
  instruction: string;
}[] = [
  { kind: "steps", label: "步骤条 Steps", instruction: "整理为步骤条 (steps)" },
  {
    kind: "callout",
    label: "提示块 Callout",
    instruction: "整理为提示块 (callout)",
  },
  { kind: "table", label: "表格 Table", instruction: "整理为对比表格 (table)" },
  { kind: "tabs", label: "标签页 Tabs", instruction: "整理为标签页 (tabs)" },
  {
    kind: "details",
    label: "折叠详情 Details",
    instruction: "整理为折叠详情 (details)",
  },
];

export const KDOC_AI_DEFAULT_LOCALES: readonly {
  value: string;
  label: string;
}[] = [
  { value: "zh-CN", label: "简体中文 (zh-CN)" },
  { value: "en-US", label: "English (en-US)" },
  { value: "ja-JP", label: "日本語 (ja-JP)" },
  { value: "ko-KR", label: "한국어 (ko-KR)" },
  { value: "fr-FR", label: "Français (fr-FR)" },
  { value: "de-DE", label: "Deutsch (de-DE)" },
  { value: "es-ES", label: "Español (es-ES)" },
];

const KDOC_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const COMPATIBLE_REWRITE_BLOCKS = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
]);

function isCompatibleSingleBlockRewrite(
  sourceType: string | null,
  outType: string,
): boolean {
  if (!sourceType) {
    return COMPATIBLE_REWRITE_BLOCKS.has(outType);
  }
  if (sourceType === outType) return true;
  return (
    (sourceType === "paragraph" || sourceType === "heading") &&
    (outType === "paragraph" || outType === "heading")
  );
}

/** 从文档上下文中截取邻近块的纯文本摘要（<= 1600 字），供 AI 保持上下文连贯。 */
export function extractSurroundingContext(
  doc: ProseMirrorNode,
  startBlockIndex: number,
  endBlockIndex: number,
): string {
  const parts: string[] = [];
  const lo = Math.max(0, startBlockIndex - 2);
  const hi = Math.min(doc.childCount - 1, endBlockIndex + 2);
  for (let i = lo; i <= hi; i += 1) {
    if (i >= startBlockIndex && i <= endBlockIndex) continue;
    const text = doc.child(i).textContent.trim();
    if (text) parts.push(text);
  }
  const joined = parts.join("\n\n");
  return joined.length > 1600 ? joined.slice(0, 1600) : joined;
}

/** 捕获触发 AI 浮层时的精确选区/块锚点快照，后续预览与取消均不污染文档。 */
export function captureAiAnchor(
  state: EditorState,
  mode: AiTriggerMode,
  explicitBlockPos?: number | null,
): CapturedAiAnchor {
  const { doc, selection } = state;
  const $from =
    explicitBlockPos != null && explicitBlockPos >= 0
      ? doc.resolve(Math.min(explicitBlockPos + 1, doc.content.size))
      : selection.$from;
  const $to =
    explicitBlockPos != null && explicitBlockPos >= 0 ? $from : selection.$to;

  const startIdx = Math.min($from.index(0), Math.max(0, doc.childCount - 1));
  const endIdx = Math.min(
    Math.max(startIdx, $to.index(0)),
    Math.max(0, doc.childCount - 1),
  );

  let blockPos = 0;
  for (let i = 0; i < startIdx; i += 1) {
    blockPos += doc.child(i).nodeSize;
  }
  let blockEnd = blockPos;
  let lastBlockPos = blockPos;
  const sourceBlocks: JSONContent[] = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    lastBlockPos = blockEnd;
    const child = doc.child(i);
    blockEnd += child.nodeSize;
    sourceBlocks.push(child.toJSON() as JSONContent);
  }

  const blockCount = endIdx - startIdx + 1;
  const firstBlock = doc.childCount > 0 ? doc.child(startIdx) : null;
  const sourceBlockId =
    blockCount === 1 && typeof firstBlock?.attrs?.id === "string"
      ? firstBlock.attrs.id
      : null;
  const sourceBlockType =
    blockCount === 1 && firstBlock ? firstBlock.type.name : null;

  const isSingleTextblock =
    mode === "selection" &&
    blockCount === 1 &&
    Boolean(firstBlock?.isTextblock) &&
    selection.$from.sameParent(selection.$to);

  const fullBlockSelected =
    mode === "block" ||
    (isSingleTextblock &&
      selection.from <= blockPos + 1 &&
      selection.to >= blockEnd - 1);

  const selectedTextRaw =
    mode === "selection" && !selection.empty
      ? doc.textBetween(selection.from, selection.to, "\n\n")
      : mode === "block"
        ? sourceBlocks
            .map((blk) => kdocBlockText(blk))
            .filter(Boolean)
            .join("\n\n")
        : "";
  const selectedText = selectedTextRaw.trim();

  let selectedKdoc: Record<string, unknown> | null = null;
  if (mode !== "insert" && blockCount === 1 && firstBlock) {
    const cleanDoc = toKdocInput({
      type: "doc",
      content: [firstBlock.toJSON() as JSONContent],
    });
    const converted = tiptapToKdoc(cleanDoc);
    if (converted.ok) {
      selectedKdoc = converted.value as unknown as Record<string, unknown>;
    }
  }

  return {
    mode,
    from: selection.from,
    to: selection.to,
    blockPos,
    blockEnd,
    lastBlockPos,
    blockCount,
    sourceBlockId,
    sourceBlockType,
    isSingleTextblock,
    fullBlockSelected,
    selectedText,
    selectedKdoc,
    sourceBlocks,
    surroundingContext: extractSurroundingContext(doc, startIdx, endIdx),
  };
}

function collectUsedBlockIds(
  doc: ProseMirrorNode,
  excludeFrom: number,
  excludeTo: number,
): Set<string> {
  const used = new Set<string>();
  doc.descendants((node, pos) => {
    if (pos >= excludeFrom && pos < excludeTo) return false;
    const id = node.attrs?.id;
    if (typeof id === "string" && KDOC_ID.test(id)) {
      used.add(id);
    }
    return true;
  });
  return used;
}

function allocateUniqueId(used: Set<string>, preferred?: unknown): string {
  if (
    typeof preferred === "string" &&
    KDOC_ID.test(preferred) &&
    !used.has(preferred)
  ) {
    used.add(preferred);
    return preferred;
  }
  let candidate = newBlockId();
  while (used.has(candidate)) {
    candidate = newBlockId();
  }
  used.add(candidate);
  return candidate;
}

function adaptNodeForSchema(
  node: JSONContent,
  schema: Schema,
  usedIds: Set<string>,
  preserveFirstId: string | null,
): JSONContent[] {
  const typeName = node.type ?? "paragraph";
  if (typeName === "text" || typeName === "hardBreak") {
    return [node];
  }
  const nodeType = schema.nodes[typeName];
  if (!nodeType) {
    // 宿主 schema 不支持该块（如 FAQ 答案编辑器禁用 details 等）：安全降级为段落。
    const text = kdocBlockText(node).trim();
    if (!text) return [];
    const id = allocateUniqueId(usedIds);
    return [
      {
        type: "paragraph",
        attrs: { id },
        content: [{ type: "text", text }],
      },
    ];
  }
  const isBlockNode = nodeType.isBlock;
  const nextAttrs: Record<string, unknown> = { ...(node.attrs ?? {}) };
  if (isBlockNode) {
    const preferred = preserveFirstId ?? nextAttrs.id;
    nextAttrs.id = allocateUniqueId(usedIds, preferred);
  }
  const adaptedChildren = node.content
    ? node.content.flatMap((child) =>
        adaptNodeForSchema(child, schema, usedIds, null),
      )
    : undefined;
  return [
    {
      ...node,
      attrs: Object.keys(nextAttrs).length > 0 ? nextAttrs : undefined,
      ...(adaptedChildren !== undefined ? { content: adaptedChildren } : {}),
    },
  ];
}

/**
 * 仅消费规范化 KDoc V1 (`kdocPreview`)，转换并校验为兼容当前编辑器 schema 的
 * ProseMirror 节点列表。任何非法 KDoc 均 fail-closed 返回 null。
 */
export function parseKdocPreviewToNodes(
  schema: Schema,
  kdocPreview: unknown,
  usedIds: Set<string>,
  preserveSourceId: { id: string; sourceType: string | null } | null = null,
): ProseMirrorNode[] | null {
  const converted = kdocToTiptap(kdocPreview);
  if (!converted.ok || !Array.isArray(converted.value.content)) {
    return null;
  }
  const rawNodes = converted.value.content as JSONContent[];
  if (rawNodes.length === 0) return null;

  const canPreserve =
    preserveSourceId !== null &&
    rawNodes.length === 1 &&
    isCompatibleSingleBlockRewrite(
      preserveSourceId.sourceType,
      rawNodes[0]?.type ?? "",
    );

  const adapted = rawNodes.flatMap((node, idx) =>
    adaptNodeForSchema(
      node,
      schema,
      usedIds,
      canPreserve && idx === 0 ? preserveSourceId.id : null,
    ),
  );
  if (adapted.length === 0) return null;

  try {
    return adapted.map((item) => schema.nodeFromJSON(item));
  } catch {
    return null;
  }
}

/**
 * 将 AI `kdocPreview` 规划为单个 ProseMirror Transaction：
 * - 单步写入，一次 Ctrl+Z 完整撤销；
 * - 替换单块且类型兼容时保留原有 `blockId`，周边块 `blockId` 绝不改变；
 * - 插入下方总是分配全新唯一 `blockId`。
 */
export function planAiApplyTransaction(
  state: EditorState,
  anchor: CapturedAiAnchor,
  kdocPreview: unknown,
  applyMode: AiApplyMode,
): Transaction | null {
  const docSize = state.doc.content.size;
  if (anchor.blockPos < 0 || anchor.blockEnd > docSize) {
    return null;
  }

  if (applyMode === "insert_below") {
    const lastNode = state.doc.nodeAt(anchor.lastBlockPos);
    const replaceEmptyInPlace =
      anchor.mode === "insert" &&
      Boolean(
        lastNode &&
        lastNode.type.name === "paragraph" &&
        lastNode.content.size === 0,
      );
    const range = replaceEmptyInPlace
      ? insertRangeAt(state.doc, anchor.lastBlockPos, false)
      : insertRangeAt(state.doc, anchor.lastBlockPos, true);
    const usedIds = collectUsedBlockIds(state.doc, range.from, range.to);
    const nodes = parseKdocPreviewToNodes(
      state.schema,
      kdocPreview,
      usedIds,
      replaceEmptyInPlace && anchor.sourceBlockId
        ? { id: anchor.sourceBlockId, sourceType: "paragraph" }
        : null,
    );
    if (!nodes || nodes.length === 0) return null;
    const tr = state.tr.replaceWith(range.from, range.to, nodes);
    const insertedEnd =
      range.from + nodes.reduce((sum, item) => sum + item.nodeSize, 0);
    tr.setSelection(
      TextSelection.near(
        tr.doc.resolve(Math.min(insertedEnd, tr.doc.content.size)),
        -1,
      ),
    );
    return tr;
  }

  // applyMode === "replace"
  const usedIds = collectUsedBlockIds(
    state.doc,
    anchor.blockPos,
    anchor.blockEnd,
  );
  const preserve =
    anchor.blockCount === 1 && anchor.sourceBlockId
      ? { id: anchor.sourceBlockId, sourceType: anchor.sourceBlockType }
      : null;
  const nodes = parseKdocPreviewToNodes(
    state.schema,
    kdocPreview,
    usedIds,
    preserve,
  );
  if (!nodes || nodes.length === 0) return null;

  // 若选区为单个文本块内部的局部文本选区，且 AI 返回单个同类型文本块，
  // 仅替换选区区间内的行内内容，完整保留该块原有 blockId 与未选中的前后文。
  if (
    anchor.mode === "selection" &&
    anchor.isSingleTextblock &&
    !anchor.fullBlockSelected &&
    nodes.length === 1 &&
    anchor.from >= anchor.blockPos + 1 &&
    anchor.to <= anchor.blockEnd - 1
  ) {
    const targetBlock = state.doc.nodeAt(anchor.blockPos);
    if (
      targetBlock &&
      targetBlock.isTextblock &&
      nodes[0].type === targetBlock.type
    ) {
      const tr = state.tr.replaceWith(anchor.from, anchor.to, nodes[0].content);
      const nextPos = Math.min(
        anchor.from + nodes[0].content.size,
        tr.doc.content.size,
      );
      tr.setSelection(TextSelection.near(tr.doc.resolve(nextPos), -1));
      return tr;
    }
  }

  const tr = state.tr.replaceWith(anchor.blockPos, anchor.blockEnd, nodes);
  const replacedEnd =
    anchor.blockPos + nodes.reduce((sum, item) => sum + item.nodeSize, 0);
  tr.setSelection(
    TextSelection.near(
      tr.doc.resolve(Math.min(replacedEnd, tr.doc.content.size)),
      -1,
    ),
  );
  return tr;
}

/** 在真实 Tiptap Editor 上执行 AI 采纳事务并恢复焦点。 */
export function applyAiPreviewToEditor(
  editor: Editor,
  anchor: CapturedAiAnchor,
  kdocPreview: unknown,
  applyMode: AiApplyMode,
): boolean {
  // P9-T006：locale 切换/保存回填会在采纳瞬间重挂载编辑器，销毁后的
  // `commands.focus()` 会抛出 "The editor view is not available" 未捕获异常。
  // 未挂载/已销毁时视为未采纳，绝不写入半挂载视图。
  if (editor.isDestroyed || !editor.view) return false;
  const tr = planAiApplyTransaction(
    editor.state,
    anchor,
    kdocPreview,
    applyMode,
  );
  if (!tr) return false;
  editor.view.dispatch(tr.scrollIntoView());
  if (!editor.isDestroyed) editor.commands.focus();
  return true;
}
