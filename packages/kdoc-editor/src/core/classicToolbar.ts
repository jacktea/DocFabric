import type { Editor } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { liftListItem } from "@tiptap/pm/schema-list";
import { NodeSelection, type EditorState } from "@tiptap/pm/state";
import { undo, redo } from "@tiptap/pm/history";
import {
  normalizeIndent,
  selectionAlign,
  selectionRanges,
  type BlockAlign,
} from "./blockFormat.ts";
import { insertKdocBlock, selectionDeepestBlockPos } from "./blockInsert.ts";
import {
  isConvertibleBlock,
  planBlockConvert,
  type BlockConvertTarget,
} from "./blockTransform.ts";
import { highlightColor, isContractOpacity } from "./color.ts";
import { blockContent, type EditorBlockRestriction } from "./extensions.ts";
import {
  canConvertBlockAt,
  canInsertBlockKindAt,
  isKindAllowedByRestriction,
  kindToNodeType,
  MAX_STRUCTURAL_NESTING_DEPTH,
  resolveNestingContext,
  STRUCTURAL_CONTAINERS,
} from "./nestingPolicy.ts";
import {
  canMergeTableCells,
  canSplitTableCells,
  currentCellBackground,
  currentCellBackgroundOpacity,
  currentCellBorder,
  isCellSelection,
  isInTableContext,
  tableMetrics,
  type TableMetrics,
} from "./tableCommands.ts";
import {
  convertibleBlocksInSelection,
  convertSelectedBlocks,
} from "./tableTextCommands.ts";
import type { BorderState } from "./border.ts";

export type KdocEditorVariant = "block" | "classic";
export type KdocEditorPreset = "classic-standard" | "classic-full";
export type ClassicToolbarBreakpoint = "wide" | "medium" | "compact" | "narrow";

export type ClassicOverflowItemId =
  | "underline"
  | "strike"
  | "code"
  | "fontSize"
  | "clearFormat"
  | "align"
  | "indentDecrease"
  | "indentIncrease"
  | "orderedList"
  | "taskList"
  | "blockquote"
  | "horizontalRule"
  | "insertComponents";

export interface ClassicBlockStyleOption {
  target: BlockConvertTarget;
  label: string;
  shortLabel: string;
}

export const CLASSIC_BLOCK_STYLE_OPTIONS: readonly ClassicBlockStyleOption[] = [
  { target: "paragraph", label: "正文", shortLabel: "正文" },
  { target: "heading-1", label: "标题 1", shortLabel: "H1" },
  { target: "heading-2", label: "标题 2", shortLabel: "H2" },
  { target: "heading-3", label: "标题 3", shortLabel: "H3" },
  { target: "heading-4", label: "标题 4", shortLabel: "H4" },
];

export interface ClassicInsertComponentOption {
  kind: string;
  label: string;
}

export const CLASSIC_FULL_COMPONENT_OPTIONS: readonly ClassicInsertComponentOption[] =
  [
    { kind: "callout", label: "提示框 (Callout)" },
    { kind: "details", label: "折叠块 (Details)" },
    { kind: "tabs", label: "标签页 (Tabs)" },
    { kind: "steps", label: "步骤条 (Steps)" },
    { kind: "columns", label: "分栏布局" },
    { kind: "codeBlock", label: "代码块" },
    { kind: "inlineMath", label: "行内公式 (LaTeX)" },
    { kind: "mathBlock", label: "块级公式 (LaTeX)" },
    { kind: "mermaidBlock", label: "Mermaid 图表" },
    { kind: "attachment", label: "附件 (Asset)" },
    { kind: "drawingBlock", label: "画板" },
    { kind: "snippetRef", label: "复用内容 (Snippet)" },
    { kind: "documentRef", label: "段落引用" },
  ];

/** DocFabric 内部专属块及高级组件：在 classic-standard 中明确屏蔽。 */
export const CLASSIC_STANDARD_EXCLUDED_KINDS: ReadonlySet<string> = new Set([
  "callout",
  "details",
  "tabs",
  "steps",
  "columns",
  "codeBlock",
  "inlineMath",
  "mathBlock",
  "mermaidBlock",
  "attachment",
  "snippetRef",
  "documentRef",
  "apiRef",
  "drawingBlock",
]);

export interface ClassicHostCapabilities {
  hasImageUpload?: boolean;
  hasImagePicker?: boolean;
  hasImageUrl?: boolean;
  hasAttachmentPicker?: boolean;
  hasDrawingEditor?: boolean;
  hasSnippetPicker?: boolean;
  hasDocumentRefPicker?: boolean;
  hasDocumentLinkPicker?: boolean;
}

export type ClassicImageActionMode = "both" | "upload" | "picker" | "none";

export interface ClassicToolbarCapabilities {
  preset: KdocEditorPreset;
  blockStyles: readonly ClassicBlockStyleOption[];
  allowBold: boolean;
  allowItalic: boolean;
  allowUnderline: boolean;
  allowStrike: boolean;
  allowInlineCode: boolean;
  allowTextStyle: boolean;
  allowHighlight: boolean;
  allowLink: boolean;
  allowDocumentLink: boolean;
  allowBulletList: boolean;
  allowOrderedList: boolean;
  allowTaskList: boolean;
  allowBlockquote: boolean;
  allowHorizontalRule: boolean;
  allowImage: boolean;
  imageMode: ClassicImageActionMode;
  hasImageUpload: boolean;
  hasImagePicker: boolean;
  hasImageUrl: boolean;
  allowTable: boolean;
  insertComponents: readonly ClassicInsertComponentOption[];
}

export interface ClassicActionGate {
  enabled: boolean;
  reason?: string;
}

const HOST_GATED_COMPONENTS = new Set([
  "attachment",
  "drawingBlock",
  "snippetRef",
  "documentRef",
]);

function hasHostSupport(
  kind: string,
  capabilities: ClassicHostCapabilities,
): boolean {
  switch (kind) {
    case "attachment":
      return Boolean(capabilities.hasAttachmentPicker);
    case "drawingBlock":
      return Boolean(capabilities.hasDrawingEditor);
    case "snippetRef":
      return Boolean(capabilities.hasSnippetPicker);
    case "documentRef":
      return Boolean(capabilities.hasDocumentRefPicker);
    default:
      return true;
  }
}

export function resolveClassicToolbarCapabilities(options: {
  preset?: KdocEditorPreset;
  restriction?: EditorBlockRestriction;
  schema?: Schema;
  insertKinds?: readonly (readonly [string, string])[];
  capabilities?: ClassicHostCapabilities;
}): ClassicToolbarCapabilities {
  const preset = options.preset ?? "classic-standard";
  const restriction = options.restriction;
  const schema = options.schema;
  const caps = options.capabilities ?? {};
  const allowedInsertSet = options.insertKinds
    ? new Set(options.insertKinds.map(([kind]) => kind))
    : null;

  const isAllowedKind = (kind: string) => {
    if (!isKindAllowedByRestriction(kind, restriction, schema)) return false;
    if (
      allowedInsertSet &&
      kind !== "paragraph" &&
      !allowedInsertSet.has(kind)
    ) {
      if (kind.startsWith("heading-") && allowedInsertSet.has("heading")) {
        return true;
      }
      return false;
    }
    return true;
  };

  const blockStyles = CLASSIC_BLOCK_STYLE_OPTIONS.filter((opt) =>
    isAllowedKind(opt.target),
  );

  const allowImage =
    isKindAllowedByRestriction("image", restriction, schema) &&
    (!allowedInsertSet ||
      allowedInsertSet.has("image") ||
      allowedInsertSet.has("image-upload"));

  const hasUpload =
    Boolean(caps.hasImageUpload) &&
    (!allowedInsertSet || allowedInsertSet.has("image-upload"));
  const hasPicker =
    Boolean(caps.hasImagePicker) &&
    (!allowedInsertSet || allowedInsertSet.has("image"));
  const hasImageUrl =
    Boolean(caps.hasImageUrl) &&
    (!allowedInsertSet ||
      allowedInsertSet.has("image") ||
      allowedInsertSet.has("image-upload"));
  const imageMode: ClassicImageActionMode =
    hasUpload && hasPicker
      ? "both"
      : hasUpload
        ? "upload"
        : hasPicker
          ? "picker"
          : "none";

  const insertComponents: ClassicInsertComponentOption[] =
    preset === "classic-full"
      ? CLASSIC_FULL_COMPONENT_OPTIONS.filter((item) => {
          if (!isKindAllowedByRestriction(item.kind, restriction, schema)) {
            return false;
          }
          if (allowedInsertSet) {
            if (!allowedInsertSet.has(item.kind)) return false;
            return (
              !HOST_GATED_COMPONENTS.has(item.kind) ||
              hasHostSupport(item.kind, caps)
            );
          }
          return hasHostSupport(item.kind, caps);
        }).map((item) => {
          const customLabel = options.insertKinds?.find(
            ([kind]) => kind === item.kind,
          )?.[1];
          return customLabel ? { kind: item.kind, label: customLabel } : item;
        })
      : [];

  return {
    preset,
    blockStyles,
    allowBold: !schema || Boolean(schema.marks.bold),
    allowItalic: !schema || Boolean(schema.marks.italic),
    allowUnderline: !schema || Boolean(schema.marks.underline),
    allowStrike: !schema || Boolean(schema.marks.strike),
    allowInlineCode: !schema || Boolean(schema.marks.code),
    allowTextStyle: !schema || Boolean(schema.marks.textStyle),
    allowHighlight: !schema || Boolean(schema.marks.highlight),
    allowLink: !schema || Boolean(schema.marks.link),
    allowDocumentLink:
      Boolean(caps.hasDocumentLinkPicker) &&
      (!schema || Boolean(schema.marks.documentLink)),
    allowBulletList: isAllowedKind("bulletList"),
    allowOrderedList: isAllowedKind("orderedList"),
    allowTaskList: isAllowedKind("taskList"),
    allowBlockquote: isAllowedKind("blockquote"),
    allowHorizontalRule: isAllowedKind("horizontalRule"),
    allowImage,
    imageMode,
    hasImageUpload: hasUpload,
    hasImagePicker: hasPicker,
    hasImageUrl,
    allowTable: isAllowedKind("table"),
    insertComponents,
  };
}

export function resolveClassicToolbarBreakpoint(
  width: number,
): ClassicToolbarBreakpoint {
  if (!Number.isFinite(width) || width <= 0 || width >= 960) return "wide";
  if (width >= 720) return "medium";
  if (width >= 520) return "compact";
  return "narrow";
}

const OVERFLOW_BY_BREAKPOINT: Record<
  ClassicToolbarBreakpoint,
  ReadonlySet<ClassicOverflowItemId>
> = {
  wide: new Set(),
  medium: new Set([
    "fontSize",
    "indentDecrease",
    "indentIncrease",
    "blockquote",
    "horizontalRule",
  ]),
  compact: new Set([
    "strike",
    "code",
    "fontSize",
    "clearFormat",
    "align",
    "indentDecrease",
    "indentIncrease",
    "taskList",
    "blockquote",
    "horizontalRule",
  ]),
  narrow: new Set([
    "underline",
    "strike",
    "code",
    "fontSize",
    "clearFormat",
    "align",
    "indentDecrease",
    "indentIncrease",
    "orderedList",
    "taskList",
    "blockquote",
    "horizontalRule",
    "insertComponents",
  ]),
};

export function classicOverflowItemsForBreakpoint(
  breakpoint: ClassicToolbarBreakpoint,
): ReadonlySet<ClassicOverflowItemId> {
  return OVERFLOW_BY_BREAKPOINT[breakpoint];
}

function findEnclosingAncestorPos(
  state: EditorState,
  types: ReadonlySet<string>,
): { pos: number; type: string } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d -= 1) {
    const node = $from.node(d);
    if (types.has(node.type.name)) {
      return { pos: $from.before(d), type: node.type.name };
    }
  }
  return null;
}

const ALL_LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
const BLOCKQUOTE_TYPE = new Set(["blockquote"]);

export function explainInsertDenial(
  state: EditorState,
  pos: number,
  kind: string,
  restriction?: EditorBlockRestriction,
): string | undefined {
  if (!isKindAllowedByRestriction(kind, restriction, state.schema)) {
    return "当前编辑器配置不支持插入此类型";
  }
  const nodeType = kindToNodeType(kind);
  const ctx = resolveNestingContext(state.doc, pos);
  if (nodeType === "table" && ctx.inTable) {
    return "表格单元格内不可再插入表格";
  }
  if (nodeType === "tabs" && ctx.inTabs) {
    return "标签页内不可再嵌套标签页";
  }
  if (nodeType === "columns" && (ctx.inColumns || ctx.inTable)) {
    return ctx.inColumns
      ? "分栏容器内不可再嵌套分栏"
      : "表格单元格内不可插入分栏";
  }
  if (
    STRUCTURAL_CONTAINERS.has(nodeType) &&
    ctx.structuralDepth + 1 > MAX_STRUCTURAL_NESTING_DEPTH
  ) {
    return `已达最大容器嵌套深度（${MAX_STRUCTURAL_NESTING_DEPTH} 层），不可再插入结构容器`;
  }
  return undefined;
}

export function evaluateClassicInsertGate(
  state: EditorState,
  kind: string,
  restriction?: EditorBlockRestriction,
  readOnly = false,
): ClassicActionGate {
  if (readOnly) return { enabled: false, reason: "只读模式下不可编辑" };
  const anchorPos = selectionDeepestBlockPos(state);
  if (canInsertBlockKindAt(state, anchorPos, kind, restriction)) {
    return { enabled: true };
  }
  return {
    enabled: false,
    reason:
      explainInsertDenial(state, anchorPos, kind, restriction) ??
      "当前上下文不允许插入该块",
  };
}

export function evaluateClassicConvertGate(
  state: EditorState,
  target: BlockConvertTarget,
  restriction?: EditorBlockRestriction,
  readOnly = false,
): ClassicActionGate {
  if (readOnly) return { enabled: false, reason: "只读模式下不可编辑" };

  if (state.selection.ranges.length > 1 || isInTableContext(state)) {
    const cellBlocks = convertibleBlocksInSelection(state);
    if (cellBlocks.length > 0 && state.selection.ranges.length > 1) {
      const anyAllowed = cellBlocks.some((blk) =>
        canConvertBlockAt(state, blk.pos, target, restriction),
      );
      if (anyAllowed) return { enabled: true };
      return {
        enabled: false,
        reason:
          explainInsertDenial(state, cellBlocks[0].pos, target, restriction) ??
          "当前选区不支持该转换",
      };
    }
  }

  if (ALL_LIST_TYPES.has(target)) {
    if (
      target === "orderedList" &&
      state.selection.$from.parent.type.name === "heading"
    ) {
      return isKindAllowedByRestriction(
        "orderedList",
        restriction,
        state.schema,
      )
        ? { enabled: true }
        : {
            enabled: false,
            reason: "当前编辑器配置不支持有序列表",
          };
    }
    const enclosingList = findEnclosingAncestorPos(state, ALL_LIST_TYPES);
    if (enclosingList?.type === target) {
      return { enabled: true };
    }
    if (enclosingList) {
      if (canConvertBlockAt(state, enclosingList.pos, target, restriction)) {
        return { enabled: true };
      }
    }
  }

  if (target.startsWith("heading-")) {
    const enclosingList = findEnclosingAncestorPos(state, ALL_LIST_TYPES);
    if (enclosingList?.type === "orderedList") {
      const listNode = state.doc.nodeAt(enclosingList.pos);
      if (
        listNode &&
        listNode.childCount === 1 &&
        canConvertBlockAt(state, enclosingList.pos, target, restriction)
      ) {
        return { enabled: true };
      }
    }
  }

  if (target === "blockquote") {
    const enclosingQuote = findEnclosingAncestorPos(state, BLOCKQUOTE_TYPE);
    if (enclosingQuote) {
      return { enabled: true };
    }
  }

  const anchorPos = selectionDeepestBlockPos(state);
  const anchorNode = state.doc.nodeAt(anchorPos);
  if (anchorNode && isConvertibleBlock(anchorNode.type.name)) {
    if (canConvertBlockAt(state, anchorPos, target, restriction)) {
      return { enabled: true };
    }
    return {
      enabled: false,
      reason:
        explainInsertDenial(state, anchorPos, target, restriction) ??
        "当前上下文不允许转换为此类型",
    };
  }

  if (canInsertBlockKindAt(state, anchorPos, target, restriction)) {
    return { enabled: true };
  }
  return {
    enabled: false,
    reason:
      explainInsertDenial(state, anchorPos, target, restriction) ??
      "当前选中块不支持此操作",
  };
}

export function currentClassicBlockStyle(
  state: EditorState,
): BlockConvertTarget | "other" {
  const { $from } = state.selection;
  if ($from.depth >= 1) {
    const parent = $from.parent;
    if (parent.type.name === "paragraph") return "paragraph";
    if (parent.type.name === "heading") {
      const level = Number(parent.attrs.level ?? 2);
      if (level >= 1 && level <= 4) {
        return `heading-${level}` as BlockConvertTarget;
      }
      return "other";
    }
  }
  return "other";
}

export function selectionHasFormattableBlock(state: EditorState): boolean {
  let found = false;
  for (const { from, to } of selectionRanges(state)) {
    state.doc.nodesBetween(from, to, (node) => {
      if (found) return false;
      if (node.type.name === "paragraph" || node.type.name === "heading") {
        found = true;
        return false;
      }
      return true;
    });
    if (found) return true;
  }
  return false;
}

export function executeClassicBlockToggle(
  editor: Editor,
  target: BlockConvertTarget,
  restriction?: EditorBlockRestriction,
): boolean {
  const { state, view } = editor;
  if (!editor.isEditable) return false;

  if (state.selection.ranges.length > 1) {
    const allowed = convertibleBlocksInSelection(state).some((blk) =>
      canConvertBlockAt(state, blk.pos, target, restriction),
    );
    if (!allowed) return false;
    return convertSelectedBlocks(editor, target);
  }

  if (ALL_LIST_TYPES.has(target)) {
    if (
      target === "orderedList" &&
      state.selection.$from.parent.type.name === "heading"
    ) {
      if (
        !isKindAllowedByRestriction("orderedList", restriction, state.schema)
      ) {
        return false;
      }
      const { $from } = state.selection;
      const headingPos = $from.before($from.depth);
      const headingNode = $from.parent;
      const nextNumbering = headingNode.attrs?.numbering !== true;
      const tr = state.tr.setNodeMarkup(headingPos, undefined, {
        ...headingNode.attrs,
        numbering: nextNumbering ? true : undefined,
        ...(nextNumbering ? {} : { numberingStart: undefined }),
      });
      view.dispatch(tr.scrollIntoView());
      editor.commands.focus();
      return true;
    }
    const enclosingList = findEnclosingAncestorPos(state, ALL_LIST_TYPES);
    if (enclosingList?.type === target) {
      const itemType =
        target === "taskList"
          ? editor.schema.nodes.taskItem
          : editor.schema.nodes.listItem;
      if (itemType && liftListItem(itemType)(state, view.dispatch)) {
        editor.commands.focus();
        return true;
      }
      const tr = planBlockConvert(
        state,
        enclosingList.pos,
        "paragraph",
        {},
        restriction,
      );
      if (tr) {
        view.dispatch(tr.scrollIntoView());
        editor.commands.focus();
        return true;
      }
      return false;
    }
    if (enclosingList) {
      const tr = planBlockConvert(
        state,
        enclosingList.pos,
        target,
        {},
        restriction,
      );
      if (tr) {
        view.dispatch(tr.scrollIntoView());
        editor.commands.focus();
        return true;
      }
      return false;
    }
  }

  if (target.startsWith("heading-")) {
    const enclosingList = findEnclosingAncestorPos(state, ALL_LIST_TYPES);
    if (enclosingList?.type === "orderedList") {
      const listNode = state.doc.nodeAt(enclosingList.pos);
      if (listNode && listNode.childCount === 1) {
        const tr = planBlockConvert(
          state,
          enclosingList.pos,
          target,
          {},
          restriction,
        );
        if (tr) {
          view.dispatch(tr.scrollIntoView());
          editor.commands.focus();
          return true;
        }
      }
    }
  }

  if (target === "blockquote") {
    const enclosingQuote = findEnclosingAncestorPos(state, BLOCKQUOTE_TYPE);
    if (enclosingQuote) {
      const tr = planBlockConvert(
        state,
        enclosingQuote.pos,
        "paragraph",
        {},
        restriction,
      );
      if (tr) {
        view.dispatch(tr.scrollIntoView());
        editor.commands.focus();
        return true;
      }
      return false;
    }
  }

  const anchorPos = selectionDeepestBlockPos(state);
  const anchorNode = state.doc.nodeAt(anchorPos);
  if (anchorNode && isConvertibleBlock(anchorNode.type.name)) {
    const tr = planBlockConvert(state, anchorPos, target, {}, restriction);
    if (tr) {
      view.dispatch(tr.scrollIntoView());
      editor.commands.focus();
      return true;
    }
    return false;
  }

  if (canInsertBlockKindAt(state, anchorPos, target, restriction)) {
    return insertKdocBlock(editor, blockContent(target), anchorPos);
  }
  return false;
}

export function clearClassicFormatting(editor: Editor): boolean {
  if (!editor.isEditable) return false;
  const { state, view } = editor;
  const clearMarkNames = [
    "bold",
    "italic",
    "underline",
    "strike",
    "code",
    "highlight",
    "textStyle",
  ] as const;
  const { from, to, empty } = state.selection;
  const tr = state.tr;
  let changed = false;

  if (empty) {
    for (const markName of clearMarkNames) {
      const markType = state.schema.marks[markName];
      if (!markType) continue;
      tr.removeStoredMark(markType);
      changed = true;
    }
  } else {
    for (const range of state.selection.ranges) {
      for (const markName of clearMarkNames) {
        const markType = state.schema.marks[markName];
        if (!markType) continue;
        if (state.doc.rangeHasMark(range.$from.pos, range.$to.pos, markType)) {
          tr.removeMark(range.$from.pos, range.$to.pos, markType);
          changed = true;
        }
      }
    }
    if (!changed && from !== to) {
      for (const markName of clearMarkNames) {
        const markType = state.schema.marks[markName];
        if (markType) tr.removeStoredMark(markType);
      }
    }
  }

  if (changed || tr.storedMarksSet) {
    view.dispatch(tr);
    editor.commands.focus();
    return true;
  }
  return false;
}

export interface ClassicToolbarStateSnapshot {
  canUndo: boolean;
  canRedo: boolean;
  blockStyle: BlockConvertTarget | "other";
  inCodeBlock: boolean;
  inTable: boolean;
  hasFormattableBlock: boolean;
  hasDocumentLink: boolean;
  isLinkActive: boolean;
  activeMarks: {
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    code: boolean;
    highlight: boolean;
  };
  textColor: string;
  fontSize: string;
  highlight: { color: string; opacity: number };
  currentAlign: BlockAlign | null;
  currentIndent: number;
  activeBlocks: {
    bulletList: boolean;
    orderedList: boolean;
    taskList: boolean;
    blockquote: boolean;
    codeBlock: boolean;
  };
  table: {
    metrics: TableMetrics | null;
    canMerge: boolean;
    canSplit: boolean;
    cellBg: string;
    cellBgOpacity: number;
    cellBorder: BorderState;
    tablePos: number | null;
  } | null;
  selectedImage: {
    id: string;
    assetId?: string;
    src?: string;
    altText?: string;
    align?: unknown;
  } | null;
  gates: {
    paragraph: ClassicActionGate;
    heading1: ClassicActionGate;
    heading2: ClassicActionGate;
    heading3: ClassicActionGate;
    heading4: ClassicActionGate;
    bulletList: ClassicActionGate;
    orderedList: ClassicActionGate;
    taskList: ClassicActionGate;
    blockquote: ClassicActionGate;
    horizontalRule: ClassicActionGate;
    image: ClassicActionGate;
    table: ClassicActionGate;
    canInsert: (kind: string) => ClassicActionGate;
    canConvert: (target: BlockConvertTarget) => ClassicActionGate;
  };
}

export function readClassicToolbarSnapshot(
  editor: Editor,
  restriction?: EditorBlockRestriction,
  readOnly = false,
): ClassicToolbarStateSnapshot {
  const { state } = editor;
  const sel = state.selection;
  const inCodeBlock = sel.$from.parent.type.spec.code === true;
  const inTable = isInTableContext(state);
  const hasFormattableBlock = selectionHasFormattableBlock(state);
  const docLinkMark = state.schema.marks.documentLink;
  const hasDocumentLink =
    Boolean(docLinkMark) &&
    !sel.empty &&
    state.doc.rangeHasMark(sel.from, sel.to, docLinkMark);

  const textStyleAttrs = editor.getAttributes("textStyle") as {
    color?: unknown;
    fontSize?: unknown;
  };
  const highlightAttrs = editor.getAttributes("highlight") as {
    color?: unknown;
    opacity?: unknown;
  };

  let currentIndent = 0;
  const deepestNode = state.doc.nodeAt(selectionDeepestBlockPos(state));
  if (deepestNode) {
    currentIndent = normalizeIndent(deepestNode.attrs?.indent);
  }

  let tablePos: number | null = null;
  if (inTable) {
    const $anchor = isCellSelection(sel)
      ? (sel as unknown as { $anchorCell: typeof sel.$from }).$anchorCell
      : sel.$from;
    for (let d = $anchor.depth; d > 0; d -= 1) {
      if ($anchor.node(d).type.name === "table") {
        tablePos = $anchor.before(d);
        break;
      }
    }
  }

  const metrics = inTable ? tableMetrics(state) : null;
  const selectedImage =
    sel instanceof NodeSelection && sel.node.type.name === "image"
      ? {
          id: String(sel.node.attrs?.id ?? ""),
          assetId:
            typeof sel.node.attrs?.assetId === "string"
              ? sel.node.attrs.assetId
              : undefined,
          src:
            typeof sel.node.attrs?.src === "string"
              ? sel.node.attrs.src
              : undefined,
          altText:
            typeof sel.node.attrs?.altText === "string"
              ? sel.node.attrs.altText
              : undefined,
          align: sel.node.attrs?.align,
        }
      : null;

  const isHeadingNumbered =
    sel.ranges.length === 1 &&
    sel.$from.parent.type.name === "heading" &&
    sel.$from.parent.attrs?.numbering === true;

  return {
    canUndo: !readOnly && undo(state),
    canRedo: !readOnly && redo(state),
    blockStyle: currentClassicBlockStyle(state),
    inCodeBlock,
    inTable,
    hasFormattableBlock,
    hasDocumentLink,
    isLinkActive: editor.isActive("link"),
    activeMarks: {
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      underline: editor.isActive("underline"),
      strike: editor.isActive("strike"),
      code: editor.isActive("code"),
      highlight: editor.isActive("highlight"),
    },
    textColor:
      typeof textStyleAttrs.color === "string" ? textStyleAttrs.color : "",
    fontSize:
      typeof textStyleAttrs.fontSize === "number"
        ? String(textStyleAttrs.fontSize)
        : "",
    highlight: {
      color:
        typeof highlightAttrs.color === "string"
          ? highlightAttrs.color
          : highlightColor,
      opacity: isContractOpacity(highlightAttrs.opacity)
        ? highlightAttrs.opacity
        : 100,
    },
    currentAlign: selectionAlign(state),
    currentIndent,
    activeBlocks: {
      bulletList: editor.isActive("bulletList"),
      orderedList: editor.isActive("orderedList") || isHeadingNumbered,
      taskList: editor.isActive("taskList"),
      blockquote: editor.isActive("blockquote"),
      codeBlock: editor.isActive("codeBlock"),
    },
    table: inTable
      ? {
          metrics,
          canMerge: !readOnly && canMergeTableCells(state),
          canSplit: !readOnly && canSplitTableCells(state),
          cellBg: currentCellBackground(state),
          cellBgOpacity: currentCellBackgroundOpacity(state),
          cellBorder: currentCellBorder(state),
          tablePos,
        }
      : null,
    selectedImage,
    gates: {
      paragraph: evaluateClassicConvertGate(
        state,
        "paragraph",
        restriction,
        readOnly,
      ),
      heading1: evaluateClassicConvertGate(
        state,
        "heading-1",
        restriction,
        readOnly,
      ),
      heading2: evaluateClassicConvertGate(
        state,
        "heading-2",
        restriction,
        readOnly,
      ),
      heading3: evaluateClassicConvertGate(
        state,
        "heading-3",
        restriction,
        readOnly,
      ),
      heading4: evaluateClassicConvertGate(
        state,
        "heading-4",
        restriction,
        readOnly,
      ),
      bulletList: evaluateClassicConvertGate(
        state,
        "bulletList",
        restriction,
        readOnly,
      ),
      orderedList: evaluateClassicConvertGate(
        state,
        "orderedList",
        restriction,
        readOnly,
      ),
      taskList: evaluateClassicConvertGate(
        state,
        "taskList",
        restriction,
        readOnly,
      ),
      blockquote: evaluateClassicConvertGate(
        state,
        "blockquote",
        restriction,
        readOnly,
      ),
      horizontalRule: evaluateClassicInsertGate(
        state,
        "horizontalRule",
        restriction,
        readOnly,
      ),
      image: evaluateClassicInsertGate(state, "image", restriction, readOnly),
      table: evaluateClassicInsertGate(state, "table", restriction, readOnly),
      canInsert: (kind: string) =>
        evaluateClassicInsertGate(state, kind, restriction, readOnly),
      canConvert: (target: BlockConvertTarget) =>
        evaluateClassicConvertGate(state, target, restriction, readOnly),
    },
  };
}
