// 共享行内 AI 写作与选区改写核心逻辑（Document 与 FAQ 共用）。
// 仅消费经后端校验/规范化的 KDoc V1 `kdocPreview`，通过单步 ProseMirror
// transaction 写入编辑器局部草稿，保留单块原有 `blockId` 与周边块 ID 稳定，
// 并支持一次 Ctrl+Z 完整撤销。

import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Selection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  KDOC_ZH_LABELS,
  kdocUiLabels,
  renderBlocks,
  renderKdocHtml,
  type KDocMark,
  type KDocNode,
} from "@docfabric/kdoc-renderer";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import { normalizeSafeHref } from "./clipboardPaste.ts";
import { newBlockId, toKdocInput } from "./extensions.ts";
import { insertRangeAt } from "./insertAnchor.ts";
import { kdocBlockText } from "@docfabric/kdoc-diff/core";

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
export type KdocAiScope = "selection" | "document";

export interface KdocAiAuthoringRequest {
  action: KdocAiAction;
  scope?: KdocAiScope;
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

export interface AiLocaleOption {
  value: string;
  label: string;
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
  targetLocales?: readonly AiLocaleOption[];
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

export const KDOC_AI_DEFAULT_LOCALES: readonly AiLocaleOption[] = [
  { value: "zh-CN", label: "简体中文 (zh-CN)" },
  { value: "en-US", label: "English (en-US)" },
  { value: "ja-JP", label: "日本語 (ja-JP)" },
  { value: "ko-KR", label: "한국어 (ko-KR)" },
  { value: "fr-FR", label: "Français (fr-FR)" },
  { value: "de-DE", label: "Deutsch (de-DE)" },
  { value: "es-ES", label: "Español (es-ES)" },
];

/**
 * 解析局部翻译的目标语言候选列表。
 * 保留所有可选语言（含当前文档语言本身，支持把拷贝到目标语言模板中的原文逐段翻译为当前语言），
 * 若当前语言不在候选列表内则补充到首项，确保当前语言始终可选。
 */
export function resolveAiTargetLocaleOptions(
  targetLocales?: readonly AiLocaleOption[],
  currentLocale?: string,
): readonly AiLocaleOption[] {
  const base =
    targetLocales && targetLocales.length > 0
      ? targetLocales
      : KDOC_AI_DEFAULT_LOCALES;
  const trimmed = currentLocale?.trim();
  if (!trimmed) return base;
  const lowered = trimmed.toLowerCase();
  if (base.some((item) => item.value.toLowerCase() === lowered)) {
    return base;
  }
  return [{ value: trimmed, label: trimmed }, ...base];
}

/**
 * 解析局部翻译默认选中的目标语言：优先匹配当前文档语言，匹配不到时回退至列表首项。
 */
export function resolveDefaultAiTargetLocale(
  options: readonly AiLocaleOption[],
  currentLocale?: string,
): string {
  const trimmed = currentLocale?.trim().toLowerCase();
  if (trimmed) {
    const matched = options.find(
      (item) => item.value.toLowerCase() === trimmed,
    );
    if (matched) return matched.value;
  }
  return options[0]?.value ?? "en-US";
}

const KDOC_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const COMPATIBLE_REWRITE_BLOCKS = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
]);

/** 仅允许对包含文本语义的块在块手柄菜单中提供「AI 改写 / 润色 / 结构化」。 */
const AI_BLOCK_MENU_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "taskList",
  "callout",
  "steps",
  "tabs",
  "details",
  "codeBlock",
]);

export function supportsBlockAiMenu(
  blockType: string | null | undefined,
): boolean {
  return typeof blockType === "string" && AI_BLOCK_MENU_TYPES.has(blockType);
}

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
    tr.setMeta(aiLiveStreamKey, null);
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
      tr.setMeta(aiLiveStreamKey, null);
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
  tr.setMeta(aiLiveStreamKey, null);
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
  // P9-T006 跟进：AI 采纳前先把选区收拢为 caret。ProseMirror history 会把
  // `replace` 事务之前的 range selection 记进 undo 栈；若 AI 采纳后撤销，
  // 整段 range 会再次成为当前选择，下一次 Enter 按 ProseMirror 语义替换选区，
  // 表现为整段正文消失。收拢事务只改 selection、不进入 history。
  const collapsed = collapseAiSelection(editor.state, anchor.to);
  if (collapsed) editor.view.dispatch(collapsed);
  const prevDoc = editor.state.doc;
  editor.view.dispatch(tr.scrollIntoView());
  if (editor.state.doc === prevDoc) return false;
  if (!editor.isDestroyed) editor.commands.focus();
  return true;
}

/**
 * 把非空 AI 选区收拢到 `to` 附近的 caret。用于 AI 采纳前的 history 基线与
 * 浮层关闭后的焦点回种，避免留下不可见的 range 被后续 Enter 当作替换选区。
 * 仅修改 selection；`addToHistory: false` 保证不污染撤销栈。
 */
export function collapseAiSelection(
  state: EditorState,
  to: number,
): Transaction | null {
  if (state.selection.empty) return null;
  let selection: Selection;
  try {
    selection = TextSelection.near(
      state.doc.resolve(Math.max(0, Math.min(to, state.doc.content.size))),
      -1,
    );
  } catch {
    return null;
  }
  if (
    selection.from === state.selection.from &&
    selection.to === state.selection.to
  )
    return null;
  return state.tr.setSelection(selection).setMeta("addToHistory", false);
}

export interface AiAnchorHighlightState {
  mode: AiTriggerMode;
  from: number;
  to: number;
  blockPos: number;
  blockEnd: number;
}

export const aiAnchorHighlightKey =
  new PluginKey<AiAnchorHighlightState | null>("aiAnchorHighlight");

/**
 * 视图层选区/块高亮插件：当 AI 浮层获取焦点（如输入框聚焦）导致浏览器原生
 * DOM 选区褪去时，通过 ProseMirror Decoration 持续保留当前 AI 作用的选区或块
 * 的视觉选中效果，纯视图层状态不写入 KDoc JSON 也不进入撤销历史。
 */
export const aiAnchorHighlightPlugin = () =>
  new Plugin<AiAnchorHighlightState | null>({
    key: aiAnchorHighlightKey,
    state: {
      init: () => null,
      apply(tr, value): AiAnchorHighlightState | null {
        const meta = tr.getMeta(aiAnchorHighlightKey) as
          AiAnchorHighlightState | null | undefined;
        if (meta !== undefined) {
          return meta;
        }
        if (!value || !tr.docChanged) {
          return value;
        }
        const from = tr.mapping.map(value.from, 1);
        const to = tr.mapping.map(value.to, -1);
        const blockPos = tr.mapping.map(value.blockPos, 1);
        const blockEnd = tr.mapping.map(value.blockEnd, -1);
        if (value.mode === "selection" && to <= from) {
          return null;
        }
        if (blockEnd <= blockPos) {
          return null;
        }
        return {
          mode: value.mode,
          from,
          to,
          blockPos,
          blockEnd,
        };
      },
    },
    props: {
      decorations: aiAnchorHighlightDecorations,
    },
  });

export function aiAnchorHighlightDecorations(
  state: EditorState,
): DecorationSet {
  const active = aiAnchorHighlightKey.getState(state);
  if (!active) return DecorationSet.empty;

  const docSize = state.doc.content.size;
  if (active.mode === "selection") {
    const from = Math.max(0, Math.min(docSize, active.from));
    const to = Math.max(from, Math.min(docSize, active.to));
    if (to > from) {
      return DecorationSet.create(state.doc, [
        Decoration.inline(from, to, { class: "kdoc-ai-selection-highlight" }),
      ]);
    }
  }

  if (active.mode === "block") {
    const blockPos = Math.max(0, Math.min(docSize, active.blockPos));
    const node = state.doc.nodeAt(blockPos);
    if (node) {
      return DecorationSet.create(state.doc, [
        Decoration.node(blockPos, blockPos + node.nodeSize, {
          class: "kdoc-ai-block-highlight",
        }),
      ]);
    }
  }

  return DecorationSet.empty;
}

/** 更新或清除 AI 作用范围的高亮装饰（不计入撤销历史）。 */
export function setAiAnchorHighlight(
  editor: Editor | null | undefined,
  anchor: CapturedAiAnchor | null,
): void {
  if (!editor || editor.isDestroyed || !editor.view) return;
  const payload: AiAnchorHighlightState | null =
    anchor && (anchor.mode === "selection" || anchor.mode === "block")
      ? {
          mode: anchor.mode,
          from: anchor.from,
          to: anchor.to,
          blockPos: anchor.blockPos,
          blockEnd: anchor.blockEnd,
        }
      : null;
  const tr = editor.state.tr
    .setMeta(aiAnchorHighlightKey, payload)
    .setMeta("addToHistory", false);
  editor.view.dispatch(tr);
}

/* ---------------------------------------------------------------------------
 * 实时流式输出（打字机）编辑器内直出预览
 * ------------------------------------------------------------------------- */

const STREAM_HEADING_RE = /^\s*(#{1,6})\s+(.*)$/;
const STREAM_FENCE_RE = /^\s*(`{3,}|~{3,})\s*([A-Za-z0-9_+.-]*)\s*$/;
const STREAM_HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const STREAM_LIST_RE = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
const STREAM_CALLOUT_OPEN_RE =
  /^:::\s*callout(?:\[([a-zA-Z]+)\]|\s+([a-zA-Z]+))?\s*$/;
const STREAM_STEPS_OPEN_RE = /^:::\s*steps(?:\s|\[|\{|$)/;
const STREAM_STEP_OPEN_RE =
  /^:::\s*step(?:\[([^\]]+)\]|(?:\{title="([^"]+)"\})|\s+(.+))?\s*$/;
const STREAM_TAB_OPEN_RE =
  /^:::\s*tab(?:\[([^\]]+)\]|(?:\{label="([^"]+)"\})|\s+(.+))?\s*$/;
const STREAM_DETAILS_OPEN_RE =
  /^:::\s*details(?:\[([^\]]+)\]|(?:\{summary="([^"]+)"\})|\s+(.+))?\s*$/;
const STREAM_BLOCKQUOTE_CALLOUT_RE =
  /^\[!(NOTE|INFO|TIP|WARNING|CAUTION|DANGER)\]\s*(.*)$/i;
const STREAM_DANGEROUS_BLOCK_RE =
  /<\s*(script|style|iframe|object|embed|svg|math|noscript)\b[^>]*>(?:[\s\S]*?<\s*\/\s*\1\s*>|[\s\S]*$)/gi;
const STREAM_ANY_TAG_RE = /<\s*\/?[A-Za-z!][^>]*>/g;

function sanitizeStreamText(
  input: string,
  preserveAngleLiterals = false,
): string {
  if (!input) return "";
  let cleaned = input.replace(STREAM_DANGEROUS_BLOCK_RE, "");
  if (!preserveAngleLiterals) {
    cleaned = cleaned.replace(STREAM_ANY_TAG_RE, "");
  }
  return cleaned;
}

function normalizeStreamCalloutKind(raw?: string): string {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "tip":
      return "tip";
    case "warning":
    case "warn":
      return "warning";
    case "danger":
    case "caution":
    case "error":
      return "danger";
    default:
      return "info";
  }
}

function splitStreamTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "\\" && trimmed[i + 1] === "|") {
      cur += "|";
      i += 1;
    } else if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isStreamTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const head = lines[idx];
  const sep = lines[idx + 1];
  if (!head.includes("|") || !sep.includes("|")) return false;
  const cells = splitStreamTableRow(sep);
  return (
    cells.length > 0 &&
    cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s+/g, "")))
  );
}

function pushInlineWithMarks(
  out: KDocNode[],
  text: string,
  marks: KDocMark[],
): void {
  const clean = sanitizeStreamText(text, false);
  if (!clean) return;
  out.push(
    marks.length > 0
      ? { type: "text", text: clean, marks }
      : { type: "text", text: clean },
  );
}

function parseInlinePlainWithMarks(
  segment: string,
  baseMarks: KDocMark[],
): KDocNode[] {
  const out: KDocNode[] = [];
  const tokenRe =
    /(\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|_([^_\n]+)_)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(segment)) !== null) {
    if (match.index > lastIdx) {
      pushInlineWithMarks(out, segment.slice(lastIdx, match.index), baseMarks);
    }
    if (match[2] !== undefined && match[3] !== undefined) {
      const safe = normalizeSafeHref(match[3]);
      if (safe) {
        out.push(
          ...parseInlinePlainWithMarks(match[2], [
            ...baseMarks,
            { type: "link", attrs: { href: safe } },
          ]),
        );
      } else {
        pushInlineWithMarks(out, match[2], baseMarks);
      }
    } else if (match[4] !== undefined || match[5] !== undefined) {
      out.push(
        ...parseInlinePlainWithMarks(match[4] ?? match[5] ?? "", [
          ...baseMarks,
          { type: "bold" },
        ]),
      );
    } else if (match[6] !== undefined) {
      out.push(
        ...parseInlinePlainWithMarks(match[6], [
          ...baseMarks,
          { type: "strike" },
        ]),
      );
    } else if (match[7] !== undefined || match[8] !== undefined) {
      out.push(
        ...parseInlinePlainWithMarks(match[7] ?? match[8] ?? "", [
          ...baseMarks,
          { type: "italic" },
        ]),
      );
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < segment.length) {
    pushInlineWithMarks(out, segment.slice(lastIdx), baseMarks);
  }
  return out;
}

/** 将行内 Markdown（含安全链接与行内代码）转换为受控 KDoc 行内节点。 */
export function parseStreamingInline(text: string): KDocNode[] {
  if (!text) return [];
  const out: KDocNode[] = [];
  const segments = text.split(/(`[^`\n]*`)/g);
  for (const segment of segments) {
    if (
      segment.startsWith("`") &&
      segment.endsWith("`") &&
      segment.length >= 2
    ) {
      const code = sanitizeStreamText(segment.slice(1, -1), true);
      if (code) {
        out.push({ type: "text", text: code, marks: [{ type: "code" }] });
      }
      continue;
    }
    out.push(...parseInlinePlainWithMarks(segment, []));
  }
  return out;
}

function isStreamContainerStart(trimmed: string): boolean {
  return (
    STREAM_STEPS_OPEN_RE.test(trimmed) ||
    trimmed.startsWith(":::tabs") ||
    trimmed.startsWith(":::details") ||
    STREAM_CALLOUT_OPEN_RE.test(trimmed)
  );
}

function streamDirectiveKind(trimmed: string): string | null {
  if (STREAM_STEPS_OPEN_RE.test(trimmed)) return "steps";
  if (STREAM_STEP_OPEN_RE.test(trimmed)) return "step";
  if (trimmed.startsWith(":::tabs")) return "tabs";
  if (trimmed.startsWith(":::tab")) return "tab";
  if (trimmed.startsWith(":::details")) return "details";
  if (STREAM_CALLOUT_OPEN_RE.test(trimmed)) return "callout";
  return null;
}

function collectStreamDirectiveBody(
  lines: string[],
  start: number,
  kind: string,
): { body: string[]; next: number } {
  const stack = [kind];
  const body: string[] = [];
  let i = start;
  let inFence = false;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      body.push(lines[i]);
      i += 1;
      continue;
    }
    if (!inFence) {
      if (trimmed === ":::") {
        stack.pop();
        if (stack.length === 0) {
          return { body, next: i + 1 };
        }
        body.push(lines[i]);
        i += 1;
        continue;
      }
      const subKind = streamDirectiveKind(trimmed);
      if (subKind) {
        const top = stack[stack.length - 1];
        if (!(
          (subKind === "step" && top === "step") ||
          (subKind === "tab" && top === "tab")
        )) {
          stack.push(subKind);
        }
      }
    }
    body.push(lines[i]);
    i += 1;
  }
  return { body, next: i };
}

function parseStreamStepsBody(inner: string[]): KDocNode[] {
  const steps: KDocNode[] = [];
  let i = 0;
  let looseLines: string[] = [];

  const flushLoose = () => {
    if (looseLines.length === 0) return;
    const children = parseStreamingBlocks(looseLines);
    looseLines = [];
    let canAppendToLast = false;
    for (const blk of children) {
      if (blk.type === "orderedList" || blk.type === "bulletList") {
        for (const li of blk.content ?? []) {
          if (li.content && li.content.length > 0) {
            steps.push({ type: "step", content: li.content });
            canAppendToLast = true;
          }
        }
        continue;
      }
      if (blk.type === "heading") {
        steps.push({ type: "step", content: [blk] });
        canAppendToLast = true;
        continue;
      }
      if (canAppendToLast && steps.length > 0) {
        steps[steps.length - 1].content = [
          ...(steps[steps.length - 1].content ?? []),
          blk,
        ];
        continue;
      }
      steps.push({ type: "step", content: [blk] });
    }
  };

  while (i < inner.length) {
    const trimmed = inner[i].trim();
    const stepMatch = STREAM_STEP_OPEN_RE.exec(trimmed);
    if (stepMatch) {
      flushLoose();
      const title = (stepMatch[1] ?? stepMatch[2] ?? stepMatch[3] ?? "").trim();
      i += 1;
      const itemLines: string[] = title ? [`### ${title}`] : [];
      let nestedDepth = 0;
      let inFence = false;
      while (i < inner.length) {
        const cur = inner[i].trim();
        if (cur.startsWith("```") || cur.startsWith("~~~")) {
          inFence = !inFence;
          itemLines.push(inner[i]);
          i += 1;
          continue;
        }
        if (!inFence) {
          if (cur === ":::") {
            if (nestedDepth > 0) {
              nestedDepth -= 1;
              itemLines.push(inner[i]);
              i += 1;
              continue;
            }
            i += 1;
            break;
          }
          if (nestedDepth === 0 && STREAM_STEP_OPEN_RE.test(cur)) {
            break;
          }
          const subKind = streamDirectiveKind(cur);
          if (subKind && subKind !== "step") {
            nestedDepth += 1;
          }
        }
        itemLines.push(inner[i]);
        i += 1;
      }
      const children = parseStreamingBlocks(itemLines);
      if (children.length > 0) {
        steps.push({ type: "step", content: children });
      }
      continue;
    }
    looseLines.push(inner[i]);
    i += 1;
  }
  flushLoose();
  return steps;
}

function parseStreamTabsBody(inner: string[]): KDocNode[] {
  const tabs: KDocNode[] = [];
  let i = 0;
  while (i < inner.length) {
    const trimmed = inner[i].trim();
    const tabMatch = STREAM_TAB_OPEN_RE.exec(trimmed);
    if (tabMatch) {
      const rawLabel = (
        tabMatch[1] ??
        tabMatch[2] ??
        tabMatch[3] ??
        "Tab"
      ).trim();
      const label = sanitizeStreamText(rawLabel, false).trim() || "Tab";
      i += 1;
      const bodyLines: string[] = [];
      while (i < inner.length) {
        const cur = inner[i].trim();
        if (cur === ":::") {
          i += 1;
          break;
        }
        if (STREAM_TAB_OPEN_RE.test(cur)) {
          break;
        }
        bodyLines.push(inner[i]);
        i += 1;
      }
      const children = parseStreamingBlocks(bodyLines);
      tabs.push({
        type: "tab",
        attrs: { label },
        content:
          children.length > 0 ? children : [{ type: "paragraph", content: [] }],
      });
      continue;
    }
    i += 1;
  }
  return tabs;
}

function parseStreamList(
  lines: string[],
  start: number,
  indent: number,
): { node: KDocNode; next: number } {
  const firstMatch = STREAM_LIST_RE.exec(lines[start]);
  const ordered = firstMatch ? /^\d+\.$/.test(firstMatch[2]) : false;
  const firstBody = firstMatch?.[3] ?? "";
  const isTask = /^\[([ xX])\]\s+/.test(firstBody);
  const items: KDocNode[] = [];
  let i = start;
  while (i < lines.length) {
    const m = STREAM_LIST_RE.exec(lines[i]);
    if (!m) break;
    const itemIndent = m[1].length;
    const itemOrdered = /^\d+\.$/.test(m[2]);
    if (itemIndent !== indent || itemOrdered !== ordered) break;
    let body = m[3];
    let checked = false;
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(body);
    if (taskMatch) {
      checked = taskMatch[1].toLowerCase() === "x";
      body = taskMatch[2];
    }
    i += 1;
    const itemContent: KDocNode[] = [
      { type: "paragraph", content: parseStreamingInline(body) },
    ];
    while (i < lines.length) {
      const cur = lines[i];
      if (!cur.trim()) break;
      const curIndent = cur.length - cur.trimStart().length;
      if (curIndent <= indent) break;
      const nested = STREAM_LIST_RE.exec(cur);
      if (nested && nested[1].length > indent) {
        const sub = parseStreamList(lines, i, nested[1].length);
        itemContent.push(sub.node);
        i = sub.next;
        continue;
      }
      const prevPara = itemContent[0];
      if (prevPara && prevPara.type === "paragraph") {
        prevPara.content = [
          ...(prevPara.content ?? []),
          { type: "hardBreak" },
          ...parseStreamingInline(cur.trim()),
        ];
      }
      i += 1;
    }
    if (isTask) {
      items.push({
        type: "taskItem",
        attrs: { checked },
        content: itemContent,
      });
    } else {
      items.push({ type: "listItem", content: itemContent });
    }
  }
  if (isTask) {
    return { node: { type: "taskList", content: items }, next: i };
  }
  if (ordered) {
    const startNum = Number.parseInt(
      /^\s*(\d+)\./.exec(lines[start] ?? "")?.[1] ?? "1",
      10,
    );
    return {
      node: {
        type: "orderedList",
        attrs: {
          start: Number.isSafeInteger(startNum) && startNum >= 1 ? startNum : 1,
        },
        content: items,
      },
      next: i,
    };
  }
  return { node: { type: "bulletList", content: items }, next: i };
}

function isStreamBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  const trimmed = line.trim();
  return (
    STREAM_FENCE_RE.test(line) ||
    isStreamContainerStart(trimmed) ||
    STREAM_HR_RE.test(line) ||
    STREAM_HEADING_RE.test(line) ||
    /^\s*>\s?/.test(line) ||
    STREAM_LIST_RE.test(line) ||
    isStreamTableStart(lines, idx)
  );
}

function parseStreamingBlocks(lines: string[]): KDocNode[] {
  const blocks: KDocNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const fence = STREAM_FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[1];
      const language = (fence[2] ?? "").trim();
      const bodyLines: string[] = [];
      const closeRe = new RegExp(`^${marker[0]}{${marker.length},}\\s*$`);
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i].trim())) {
        bodyLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const text = bodyLines.join("\n");
      blocks.push({
        type: "codeBlock",
        attrs: language ? { language } : {},
        content: text ? [{ type: "text", text }] : [],
      });
      continue;
    }

    if (trimmed.startsWith(":::")) {
      if (STREAM_STEPS_OPEN_RE.test(trimmed)) {
        const { body, next } = collectStreamDirectiveBody(
          lines,
          i + 1,
          "steps",
        );
        const steps = parseStreamStepsBody(body);
        if (steps.length > 0) {
          blocks.push({ type: "steps", content: steps });
        } else if (body.length > 0) {
          blocks.push(...parseStreamingBlocks(body));
        }
        i = next;
        continue;
      }
      if (trimmed.startsWith(":::tabs")) {
        const { body, next } = collectStreamDirectiveBody(lines, i + 1, "tabs");
        const tabs = parseStreamTabsBody(body);
        if (tabs.length > 0) {
          blocks.push({ type: "tabs", content: tabs });
        } else if (body.length > 0) {
          blocks.push(...parseStreamingBlocks(body));
        }
        i = next;
        continue;
      }
      if (trimmed.startsWith(":::details")) {
        const { body, next } = collectStreamDirectiveBody(
          lines,
          i + 1,
          "details",
        );
        const m = STREAM_DETAILS_OPEN_RE.exec(trimmed);
        const summaryRaw = (m?.[1] ?? m?.[2] ?? m?.[3] ?? "详情").trim();
        const summary = sanitizeStreamText(summaryRaw, false).trim() || "详情";
        const children = parseStreamingBlocks(body);
        blocks.push({
          type: "details",
          attrs: { summary },
          content:
            children.length > 0
              ? children
              : [{ type: "paragraph", content: [] }],
        });
        i = next;
        continue;
      }
      const calloutMatch = STREAM_CALLOUT_OPEN_RE.exec(trimmed);
      if (calloutMatch) {
        const { body, next } = collectStreamDirectiveBody(
          lines,
          i + 1,
          "callout",
        );
        const kind = normalizeStreamCalloutKind(
          calloutMatch[1] ?? calloutMatch[2],
        );
        const children = parseStreamingBlocks(body);
        blocks.push({
          type: "callout",
          attrs: { kind },
          content:
            children.length > 0
              ? children
              : [{ type: "paragraph", content: [] }],
        });
        i = next;
        continue;
      }
    }

    if (STREAM_HR_RE.test(line)) {
      blocks.push({ type: "divider" });
      i += 1;
      continue;
    }

    const heading = STREAM_HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(6, Math.max(1, heading[1].length));
      blocks.push({
        type: "heading",
        attrs: { level },
        content: parseStreamingInline(heading[2].trim()),
      });
      i += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      const firstTrimmed = (quoted[0] ?? "").trim();
      const callout = STREAM_BLOCKQUOTE_CALLOUT_RE.exec(firstTrimmed);
      if (callout) {
        const kind = normalizeStreamCalloutKind(callout[1]);
        const restLines = [
          ...(callout[2] ? [callout[2]] : []),
          ...quoted.slice(1),
        ];
        const children = parseStreamingBlocks(restLines);
        blocks.push({
          type: "callout",
          attrs: { kind },
          content:
            children.length > 0
              ? children
              : [{ type: "paragraph", content: [] }],
        });
      } else {
        const children = parseStreamingBlocks(quoted);
        blocks.push({
          type: "blockquote",
          content:
            children.length > 0
              ? children
              : [{ type: "paragraph", content: [] }],
        });
      }
      continue;
    }

    if (isStreamTableStart(lines, i)) {
      const headerCells = splitStreamTableRow(lines[i]);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        bodyRows.push(splitStreamTableRow(lines[i]));
        i += 1;
      }
      const colCount = Math.max(
        headerCells.length,
        ...bodyRows.map((r) => r.length),
      );
      const rows: KDocNode[] = [
        {
          type: "tableRow",
          content: Array.from({ length: colCount }, (_, cIdx) => ({
            type: "tableHeader",
            content: [
              {
                type: "paragraph",
                content: parseStreamingInline(headerCells[cIdx] ?? ""),
              },
            ],
          })),
        },
        ...bodyRows.map((row) => ({
          type: "tableRow",
          content: Array.from({ length: colCount }, (_, cIdx) => ({
            type: "tableCell",
            content: [
              {
                type: "paragraph",
                content: parseStreamingInline(row[cIdx] ?? ""),
              },
            ],
          })),
        })),
      ];
      blocks.push({ type: "table", content: rows });
      continue;
    }

    const listMatch = STREAM_LIST_RE.exec(line);
    if (listMatch) {
      const list = parseStreamList(lines, i, listMatch[1].length);
      blocks.push(list.node);
      i = list.next;
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      (paraLines.length === 0 || !isStreamBlockStart(lines, i))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length === 0 && i < lines.length) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const inlineContent: KDocNode[] = [];
    paraLines.forEach((part, partIdx) => {
      const hardBreak = / {2,}$/.test(part) || /\\$/.test(part);
      const text = part.replace(/\\$/, "").trimEnd();
      inlineContent.push(...parseStreamingInline(text));
      if (partIdx < paraLines.length - 1) {
        if (hardBreak) {
          inlineContent.push({ type: "hardBreak" });
        } else {
          inlineContent.push({ type: "text", text: " " });
        }
      }
    });
    if (inlineContent.length > 0) {
      blocks.push({ type: "paragraph", content: inlineContent });
    }
  }
  return blocks;
}

/**
 * 将流式增量 Markdown/文本解析为安全的 KDocNode 数组，用于编辑器内实时渲染。
 * 严格屏蔽原始 HTML/Script 与非法链接，并容忍尚未闭合的代码块/容器/行内格式。
 */
export function parseStreamingMarkdownToKdocNodes(
  markdown: string,
): KDocNode[] {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return [];
  return parseStreamingBlocks(normalized.split("\n"));
}

/**
 * Incremental block cache for AI live streaming (P8-T019).
 * Streaming markdown is append-only. Completed blocks before the last blank
 * line never change, so their parsed nodes and rendered HTML are reused; only
 * the trailing (possibly incomplete) block is re-parsed each update. This
 * removes the per-frame O(entire stream) re-parse and render.
 */
interface StreamingRenderCache {
  prefixText: string;
  prefixLength: number;
  nodes: KDocNode[];
  html: string;
}

let streamingRenderCache: StreamingRenderCache | null = null;

const STREAM_CARET_HTML =
  '<span class="kdoc-ai-stream-caret" aria-hidden="true"></span>';

/** Last blank line that is outside code fences and ::: containers. */
function findIncrementalBoundary(markdown: string): number {
  let offset = 0;
  let fenceDepth = 0;
  let containerDepth = 0;
  let lastBoundary = 0;
  for (const line of markdown.split("\n")) {
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      fenceDepth = fenceDepth === 0 ? 1 : 0;
    } else if (fenceDepth === 0) {
      if (/^:::/.test(trimmed)) {
        if (trimmed === ":::" || trimmed === ":::end") {
          containerDepth = Math.max(0, containerDepth - 1);
        } else {
          containerDepth += 1;
        }
      }
    }
    offset += line.length + 1;
    if (
      fenceDepth === 0 &&
      containerDepth === 0 &&
      trimmed === "" &&
      offset <= markdown.length
    ) {
      lastBoundary = offset;
    }
  }
  return lastBoundary;
}

function renderStreamingNodes(nodes: readonly KDocNode[]): string {
  if (nodes.length === 0) return "";
  return renderBlocks([...nodes], { emitIds: false, emitBlockIds: false });
}

function joinStreamingHtml(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  // renderBlocks joins top-level blocks with "\n"; separate segments must
  // preserve that separator or incremental output differs from a full render.
  return `${left}\n${right}`;
}

function parseAndRenderStreaming(normalized: string): {
  nodes: KDocNode[];
  html: string;
} {
  if (!normalized.trim()) return { nodes: [], html: "" };
  const boundary = findIncrementalBoundary(normalized);
  let cache = streamingRenderCache;
  if (
    !cache ||
    boundary < cache.prefixLength ||
    !normalized.startsWith(cache.prefixText)
  ) {
    cache = { prefixText: "", prefixLength: 0, nodes: [], html: "" };
  }
  if (boundary > cache.prefixLength) {
    const completed = normalized.slice(cache.prefixLength, boundary);
    const completedNodes =
      completed.trim().length > 0
        ? parseStreamingMarkdownToKdocNodes(completed)
        : [];
    cache = {
      prefixText: normalized.slice(0, boundary),
      prefixLength: boundary,
      nodes: [...cache.nodes, ...completedNodes],
      html: joinStreamingHtml(cache.html, renderStreamingNodes(completedNodes)),
    };
    streamingRenderCache = cache;
  }
  const tail = normalized.slice(cache.prefixLength);
  const tailNodes =
    tail.trim().length > 0 ? parseStreamingMarkdownToKdocNodes(tail) : [];
  return {
    nodes: [...cache.nodes, ...tailNodes],
    html: joinStreamingHtml(cache.html, renderStreamingNodes(tailNodes)),
  };
}

function renderStreamingMarkdownToHtmlCached(
  markdown: string,
  streaming: boolean,
): string {
  if (!markdown.trim()) {
    streamingRenderCache = null;
    return streaming
      ? `<p class="kdoc-p kdoc-ai-live-waiting">正在生成内容…${STREAM_CARET_HTML}</p>`
      : "";
  }
  const normalized = markdown.replace(/\r\n?/g, "\n");
  let html = parseAndRenderStreaming(normalized).html;
  if (!html) {
    return streaming
      ? `<p class="kdoc-p kdoc-ai-live-waiting">正在生成内容…${STREAM_CARET_HTML}</p>`
      : "";
  }
  if (streaming) {
    html = html.replace(
      /<details class="kdoc-details"/g,
      '<details open class="kdoc-details"',
    );
    html = injectTypewriterCaret(html);
  }
  return html;
}

/**
 * 将实时流式文本渲染为与 KDoc 编辑器/读者端同源的 HTML 片段，
 * 并在末尾附带打字机光标指示器。
 */
export function renderStreamingMarkdownToHtml(
  markdown: string,
  streaming: boolean,
): string {
  const result = renderStreamingMarkdownToHtmlCached(markdown, streaming);
  return result;
}

/** Reset the incremental cache (stream start/new request/tests). */
export function resetStreamingRenderCache(): void {
  streamingRenderCache = null;
}

function injectTypewriterCaret(html: string): string {
  const closingTags = [
    "</p>",
    "</h1>",
    "</h2>",
    "</h3>",
    "</h4>",
    "</h5>",
    "</h6>",
    "</code>",
    "</summary>",
  ];
  let bestIdx = -1;
  for (const tag of closingTags) {
    const idx = html.lastIndexOf(tag);
    if (idx > bestIdx) bestIdx = idx;
  }
  const lastHrIdx = html.lastIndexOf("<hr");
  if (lastHrIdx > bestIdx) {
    return `${html}${STREAM_CARET_HTML}`;
  }
  if (bestIdx >= 0) {
    return `${html.slice(0, bestIdx)}${STREAM_CARET_HTML}${html.slice(bestIdx)}`;
  }
  return `${html}${STREAM_CARET_HTML}`;
}

/**
 * 将已校验的 KDoc V1 `kdocPreview` 文档渲染为与编辑器/读者同源的只读 HTML 预览，
 * 用于在用户确认「替换选区 / 插入下方」前直观查看最终排版效果。
 */
export function renderKdocPreviewHtml(
  kdocPreview: unknown,
  options?: { locale?: string },
): string | null {
  const converted = kdocToTiptap(kdocPreview);
  if (!converted.ok || !Array.isArray(converted.value.content)) {
    return null;
  }
  const rawContent = (kdocPreview as { content?: unknown }).content;
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    return null;
  }
  const html = renderKdocHtml(rawContent as KDocNode[], {
    emitIds: false,
    emitBlockIds: false,
    labels: options?.locale ? kdocUiLabels(options.locale) : KDOC_ZH_LABELS,
  });
  return html.replace(
    /<details class="kdoc-details"/g,
    '<details open class="kdoc-details"',
  );
}

export interface AiLiveStreamState {
  anchor: CapturedAiAnchor;
  text: string;
  streaming: boolean;
}

export const aiLiveStreamKey = new PluginKey<AiLiveStreamState | null>(
  "aiLiveStream",
);

/**
 * 编辑器内实时 AI 流式写作装饰插件：在 `/` 起草或空行插入模式下，
 * 将模型流式输出直接以 KDoc 样式 + 打字机光标渲染于文档对应位置，
 * 纯视图层状态不修改 ProseMirror doc、不进入撤销栈也不触发草稿保存。
 */
export const aiLiveStreamPlugin = () =>
  new Plugin<AiLiveStreamState | null>({
    key: aiLiveStreamKey,
    state: {
      init: () => null,
      apply(tr, value): AiLiveStreamState | null {
        const meta = tr.getMeta(aiLiveStreamKey) as
          AiLiveStreamState | null | undefined;
        if (meta !== undefined) {
          return meta;
        }
        if (!value || !tr.docChanged) {
          return value;
        }
        const lastBlockPos = tr.mapping.map(value.anchor.lastBlockPos, 1);
        const blockPos = tr.mapping.map(value.anchor.blockPos, 1);
        const blockEnd = tr.mapping.map(value.anchor.blockEnd, -1);
        if (lastBlockPos < 0 || lastBlockPos > tr.doc.content.size) {
          return null;
        }
        return {
          ...value,
          anchor: {
            ...value.anchor,
            blockPos,
            blockEnd: Math.max(blockPos, blockEnd),
            lastBlockPos,
          },
        };
      },
    },
    props: {
      decorations: aiLiveStreamDecorations,
    },
  });

export function aiLiveStreamDecorations(state: EditorState): DecorationSet {
  const active = aiLiveStreamKey.getState(state);
  if (!active) return DecorationSet.empty;

  const docSize = state.doc.content.size;
  const lastPos = Math.max(0, Math.min(docSize, active.anchor.lastBlockPos));
  const lastNode = state.doc.nodeAt(lastPos);
  const replaceEmptyInPlace =
    active.anchor.mode === "insert" &&
    Boolean(
      lastNode &&
      lastNode.type.name === "paragraph" &&
      lastNode.content.size === 0,
    );

  const widgetPos = replaceEmptyInPlace
    ? lastPos
    : Math.min(docSize, lastPos + (lastNode?.nodeSize ?? 0));
  const html = renderStreamingMarkdownToHtml(active.text, active.streaming);
  if (!html) return DecorationSet.empty;

  const decos: Decoration[] = [];
  if (replaceEmptyInPlace && lastNode) {
    decos.push(
      Decoration.node(lastPos, lastPos + lastNode.nodeSize, {
        class: "kdoc-ai-live-placeholder",
      }),
    );
  }
  decos.push(
    Decoration.widget(
      widgetPos,
      () => {
        const el = document.createElement("div");
        el.className = "kdoc-ai-live-stream";
        el.setAttribute("data-testid", "kdoc-ai-live-stream");
        el.setAttribute("aria-live", "polite");
        el.setAttribute("contenteditable", "false");
        el.innerHTML = html;
        return el;
      },
      { side: replaceEmptyInPlace ? -1 : 1 },
    ),
  );
  return DecorationSet.create(state.doc, decos);
}

/** 更新或清除编辑器内实时 AI 流式渲染装饰（不计入撤销历史，不触发文档保存）。 */
export function setAiLiveStream(
  editor: Editor | null | undefined,
  payload: AiLiveStreamState | null,
): void {
  if (!editor || editor.isDestroyed || !editor.view) return;
  const tr = editor.state.tr
    .setMeta(aiLiveStreamKey, payload)
    .setMeta("addToHistory", false);
  editor.view.dispatch(tr);
}

/**
 * 在整篇文档/草稿内更新或清除实时流式输出装饰（用于新建语言变体后直接在草稿中实时输出译文）。
 */
export function setDocumentLiveStream(
  editor: Editor | null | undefined,
  live: { text: string; streaming: boolean } | null,
): void {
  if (!editor || editor.isDestroyed || !editor.view) return;
  if (!live) {
    setAiLiveStream(editor, null);
    return;
  }
  const doc = editor.state.doc;
  const firstNode = doc.childCount > 0 ? doc.child(0) : null;
  const blockEnd = firstNode ? firstNode.nodeSize : 0;
  const anchor: CapturedAiAnchor = {
    mode: "insert",
    from: 0,
    to: 0,
    blockPos: 0,
    blockEnd,
    lastBlockPos: 0,
    blockCount: 1,
    sourceBlockId:
      typeof firstNode?.attrs?.id === "string" ? firstNode.attrs.id : null,
    sourceBlockType: firstNode?.type.name ?? "paragraph",
    isSingleTextblock: Boolean(firstNode?.isTextblock),
    fullBlockSelected: false,
    selectedText: "",
    selectedKdoc: null,
    sourceBlocks: [],
    surroundingContext: "",
  };
  setAiLiveStream(editor, {
    anchor,
    text: live.text,
    streaming: live.streaming,
  });
}

/**
 * 将已校验的整篇 KDoc 文档单步替换或追加到真实编辑器中（保留一次 Ctrl+Z 撤销能力）。
 */
export function applyWholeDocumentKdocToEditor(
  editor: Editor,
  kdocDoc: unknown,
  mode: "replace" | "append" = "replace",
): boolean {
  if (editor.isDestroyed || !editor.view) return false;
  const { doc, schema } = editor.state;
  const usedIds =
    mode === "replace" ? new Set<string>() : collectUsedBlockIds(doc, -1, -1);
  const nodes = parseKdocPreviewToNodes(schema, kdocDoc, usedIds, null);
  if (!nodes || nodes.length === 0) return false;

  if (mode === "replace") {
    const tr = editor.state.tr
      .replaceWith(0, doc.content.size, nodes)
      .setMeta(aiLiveStreamKey, null);
    tr.setSelection(TextSelection.near(tr.doc.resolve(0), 1));
    editor.view.dispatch(tr.scrollIntoView());
    if (editor.state.doc === doc) return false;
    if (!editor.isDestroyed) editor.commands.focus();
    return true;
  }

  const isSingleEmptyParagraph =
    doc.childCount === 1 &&
    doc.child(0).type.name === "paragraph" &&
    doc.child(0).content.size === 0;
  const from = isSingleEmptyParagraph ? 0 : doc.content.size;
  const to = doc.content.size;
  const tr = editor.state.tr
    .replaceWith(from, to, nodes)
    .setMeta(aiLiveStreamKey, null);
  const endPos = Math.min(
    from + nodes.reduce((sum, item) => sum + item.nodeSize, 0),
    tr.doc.content.size,
  );
  tr.setSelection(TextSelection.near(tr.doc.resolve(endPos), -1));
  editor.view.dispatch(tr.scrollIntoView());
  if (editor.state.doc === doc) return false;
  if (!editor.isDestroyed) editor.commands.focus();
  return true;
}
