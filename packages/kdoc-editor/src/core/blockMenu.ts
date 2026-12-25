// 块手柄合并交互与菜单分类纯逻辑：空块 `+` 与有内容 `[类型图标 + 6点]` 的
// 状态判定、图标映射、基础/常用分组、顶部转换网格与剪贴板/删除事务。
import type { Editor, JSONContent } from "@tiptap/core";
import {
  DOMSerializer,
  Fragment,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import {
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { KdocStructureConstraint } from "@docfabric/kdoc-tiptap/permissions";
import {
  BLOCK_PERMISSION_MOVE_META,
  canDeleteBlockAt,
  canEditBlockAt,
  canInsertAtPos,
  canMoveBlockAt as canMoveBlockPermissionAt,
  type BlockPermissionMoveMeta,
} from "./blockPermission.ts";
import { safeNodeAt } from "./blockRail.ts";
import {
  selectBlockInTransaction,
  type BlockConvertTarget,
} from "./blockTransform.ts";
import { newBlockId, type EditorBlockRestriction } from "./extensions.ts";
import {
  canConvertBlockAt,
  canInsertBlockKindAt,
  NON_EMPTY_CONTAINER_PARENTS,
} from "./nestingPolicy.ts";

export type BlockMenuIconName =
  | "text-type"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "heading-4"
  | "ordered-list"
  | "bullet-list"
  | "task-list"
  | "code-block"
  | "quote"
  | "callout"
  | "divider"
  | "table"
  | "image"
  | "paperclip"
  | "snippet"
  | "file-text"
  | "external-link"
  | "steps"
  | "tabs"
  | "details"
  | "columns"
  | "section"
  | "sigma"
  | "mermaid"
  | "drawing"
  | "plus";

export type InsertItemTone = "emerald" | "amber" | "sky" | "indigo" | "slate";

export interface InsertMenuEntry {
  kind: string;
  label: string;
  icon: BlockMenuIconName;
  hasSubmenu?: boolean;
  tone?: InsertItemTone;
}

export interface ConvertGridEntry {
  target: BlockConvertTarget;
  label: string;
  icon: BlockMenuIconName;
  tone?: InsertItemTone;
}

/** 仅当块是空段落时视为空块（左侧显示 `+`，点击用于选择当前块类型）。 */
export function isEmptyParagraphBlock(
  node: ProseMirrorNode | null | undefined,
): boolean {
  return !!node && node.type.name === "paragraph" && node.content.size === 0;
}

/** 根据块节点映射与新建面板一致的颜色 tone（桌面/常用同源）。 */
export function blockTypeTone(
  node: ProseMirrorNode | null | undefined,
): InsertItemTone {
  if (!node) return "slate";
  if (node.type.name === "heading") {
    const level = Number(node.attrs?.level ?? 2);
    const kind = `heading-${Math.min(4, Math.max(1, level))}`;
    return INSERT_META[kind]?.tone ?? "slate";
  }
  return INSERT_META[node.type.name]?.tone ?? "slate";
}

/** 根据块节点映射左侧合并手柄及转换网格的类型图标。 */
export function blockTypeIcon(
  node: ProseMirrorNode | null | undefined,
): BlockMenuIconName {
  if (!node) return "text-type";
  switch (node.type.name) {
    case "paragraph":
      return "text-type";
    case "heading": {
      const level = Number(node.attrs?.level ?? 2);
      if (level === 1) return "heading-1";
      if (level === 2) return "heading-2";
      if (level === 3) return "heading-3";
      return "heading-4";
    }
    case "orderedList":
      return "ordered-list";
    case "bulletList":
      return "bullet-list";
    case "taskList":
      return "task-list";
    case "codeBlock":
      return "code-block";
    case "blockquote":
      return "quote";
    case "callout":
      return "callout";
    case "horizontalRule":
      return "divider";
    case "table":
      return "table";
    case "image":
      return "image";
    case "attachment":
      return "paperclip";
    case "steps":
      return "steps";
    case "tabs":
      return "tabs";
    case "details":
      return "details";
    case "columns":
      return "columns";
    case "section":
      return "section";
    case "documentInclude":
      return "file-text";
    case "snippetRef":
      return "snippet";
    case "documentRef":
      return "file-text";
    case "mathBlock":
      return "sigma";
    case "mermaidBlock":
      return "mermaid";
    case "drawingBlock":
      return "drawing";
    default:
      return "text-type";
  }
}

/** `+` 模式“基础”分类的固定展示顺序（6 列网格布局）。 */
export const INSERT_BASIC_ORDER: readonly string[] = [
  "paragraph",
  "heading-1",
  "heading-2",
  "heading-3",
  "heading-4",
  "orderedList",
  "bulletList",
  "taskList",
  "codeBlock",
  "blockquote",
  "callout",
  "horizontalRule",
];

const BASIC_EDITABLE_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "codeBlock",
]);

/** 判断节点类型是否属于可输入/编辑的基础类块（键入操作期间自动隐藏左侧块手柄，直至再次鼠标聚焦或 hover）。 */
export function isBasicEditableBlockType(
  typeName: string | null | undefined,
): boolean {
  return !!typeName && BASIC_EDITABLE_BLOCK_TYPES.has(typeName);
}

const BASIC_SET = new Set(INSERT_BASIC_ORDER);

const INSERT_META: Record<
  string,
  { icon: BlockMenuIconName; hasSubmenu?: boolean; tone?: InsertItemTone }
> = {
  paragraph: { icon: "text-type" },
  "heading-1": { icon: "heading-1" },
  "heading-2": { icon: "heading-2" },
  "heading-3": { icon: "heading-3" },
  "heading-4": { icon: "heading-4" },
  orderedList: { icon: "ordered-list" },
  bulletList: { icon: "bullet-list" },
  taskList: { icon: "task-list" },
  codeBlock: { icon: "code-block" },
  blockquote: { icon: "quote" },
  callout: { icon: "callout" },
  horizontalRule: { icon: "divider" },
  table: { icon: "table", hasSubmenu: true, tone: "emerald" },
  image: { icon: "image", tone: "amber" },
  "image-upload": { icon: "image", tone: "amber" },
  attachment: { icon: "paperclip", tone: "sky" },
  steps: { icon: "steps", tone: "indigo" },
  tabs: { icon: "tabs", tone: "indigo" },
  details: { icon: "details", tone: "indigo" },
  columns: { icon: "columns", hasSubmenu: true, tone: "indigo" },
  section: { icon: "section", tone: "indigo" },
  snippetRef: { icon: "snippet", tone: "indigo" },
  documentRef: { icon: "file-text", tone: "sky" },
  inlineMath: { icon: "sigma", tone: "indigo" },
  mathBlock: { icon: "sigma", tone: "indigo" },
  mermaidBlock: { icon: "mermaid", tone: "indigo" },
  drawingBlock: { icon: "drawing", tone: "indigo" },
};

const COMMON_ORDER: readonly string[] = [
  "image",
  "image-upload",
  "attachment",
  "table",
  "inlineMath",
  "mathBlock",
  "mermaidBlock",
  "drawingBlock",
  "steps",
  "tabs",
  "details",
  "columns",
  "section",
  "snippetRef",
  "documentRef",
];

/** 将宿主传入或核心 insertKinds 分组为“基础（图标网格）”和“常用（列表）”。 */
export function groupInsertItems(
  items: readonly (readonly [string, string])[],
): { basic: InsertMenuEntry[]; common: InsertMenuEntry[] } {
  const byKind = new Map<string, string>();
  for (const [kind, label] of items) {
    if (!byKind.has(kind)) byKind.set(kind, label);
  }
  const basic: InsertMenuEntry[] = [];
  for (const kind of INSERT_BASIC_ORDER) {
    const label = byKind.get(kind);
    if (!label) continue;
    const meta = INSERT_META[kind] ?? { icon: "text-type" };
    basic.push({
      kind,
      label,
      icon: meta.icon,
      tone: meta.tone ?? "slate",
    });
  }

  const common: InsertMenuEntry[] = [];
  const seenCommon = new Set<string>();
  for (const kind of COMMON_ORDER) {
    const label = byKind.get(kind);
    if (!label) continue;
    seenCommon.add(kind);
    const meta = INSERT_META[kind] ?? { icon: "plus", tone: "slate" };
    common.push({
      kind,
      label,
      icon: meta.icon,
      hasSubmenu: meta.hasSubmenu,
      tone: meta.tone ?? "slate",
    });
  }
  // 兜底保留宿主提供的其余未知类型，避免受限或扩展项丢失。
  for (const [kind, label] of items) {
    if (BASIC_SET.has(kind) || seenCommon.has(kind)) continue;
    seenCommon.add(kind);
    const meta = INSERT_META[kind] ?? { icon: "plus", tone: "slate" };
    common.push({
      kind,
      label,
      icon: meta.icon,
      hasSubmenu: meta.hasSubmenu,
      tone: meta.tone ?? "slate",
    });
  }
  return { basic, common };
}

const RAW_CONVERT_GRID_ENTRIES: readonly ConvertGridEntry[] = [
  { target: "paragraph", label: "正文文本", icon: "text-type" },
  { target: "heading-1", label: "标题 1", icon: "heading-1" },
  { target: "heading-2", label: "标题 2", icon: "heading-2" },
  { target: "heading-3", label: "标题 3", icon: "heading-3" },
  { target: "heading-4", label: "标题 4", icon: "heading-4" },
  { target: "orderedList", label: "有序列表", icon: "ordered-list" },
  { target: "bulletList", label: "无序列表", icon: "bullet-list" },
  { target: "taskList", label: "任务列表", icon: "task-list" },
  { target: "codeBlock", label: "代码块", icon: "code-block" },
  { target: "mermaidBlock", label: "Mermaid 图表", icon: "mermaid" },
  { target: "blockquote", label: "引用", icon: "quote" },
  { target: "callout", label: "提示 Callout", icon: "callout" },
];

/** 有内容模式顶部类型切换网格（6 列）。 */
export const CONVERT_GRID_ENTRIES: readonly ConvertGridEntry[] =
  RAW_CONVERT_GRID_ENTRIES.map((entry) => ({
    ...entry,
    tone: INSERT_META[entry.target]?.tone ?? "slate",
  }));

/**
 * 删除任意深度的指定块；若删除后其直接父容器（doc / details / tab / callout /
 * step / tableCell / tableHeader / blockquote / listItem / taskItem）不再包含
 * 任何子块，则在同一事务内原位补回带新 blockId 的空段落并落焦，确保单步 Cmd/Ctrl+Z
 * 完整撤销且绝不误删外层容器。
 */
export function deleteBlockTransaction(
  state: EditorState,
  pos: number,
  paragraphId: () => string = newBlockId,
): Transaction | null {
  const node = safeNodeAt(state.doc, pos);
  if (!node) return null;
  if (!canDeleteBlockAt(state, pos)) return null;
  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;

  if (parent.childCount === 1) {
    if (NON_EMPTY_CONTAINER_PARENTS.has(parent.type.name)) {
      const paragraphType = state.schema.nodes.paragraph;
      if (!paragraphType) return null;
      const empty = paragraphType.create({ id: paragraphId() });
      const tr = state.tr.replaceWith(pos, pos + node.nodeSize, empty);
      const caretPos = Math.min(pos + 1, tr.doc.content.size);
      tr.setSelection(TextSelection.near(tr.doc.resolve(caretPos)));
      return tr;
    }
    if ($pos.depth > 0) {
      return deleteBlockTransaction(
        state,
        $pos.before($pos.depth),
        paragraphId,
      );
    }
  }

  const tr = state.tr.delete(pos, pos + node.nodeSize);
  const parentStart = $pos.depth > 0 ? $pos.start($pos.depth) : 0;
  const mappedEnd = tr.mapping.map(
    $pos.depth > 0 ? $pos.end($pos.depth) : state.doc.content.size,
  );
  const fallbackPos = Math.max(
    parentStart,
    Math.min(pos, Math.max(parentStart, mappedEnd - 1)),
  );
  try {
    tr.setSelection(TextSelection.near(tr.doc.resolve(fallbackPos)));
  } catch {
    // 保持 ProseMirror 默认映射选区
  }
  return tr;
}

/** 按位置过滤插入菜单项（叠加 restriction、structureConstraint、权限与 R1/R2/R3 嵌套规则）。 */
export function filterInsertItemsForPos(
  items: readonly (readonly [string, string])[],
  state: EditorState,
  pos: number,
  restriction?: EditorBlockRestriction,
  structureConstraint?: KdocStructureConstraint,
): (readonly [string, string])[] {
  return items.filter(([kind]) =>
    canInsertBlockKindAt(state, pos, kind, restriction, structureConstraint, {
      source: "menu",
    }),
  );
}

/** 按位置过滤块转换目标（叠加 restriction、structureConstraint、权限与 R1/R2/R3 嵌套规则）。 */
export function allowedConvertTargetsAt(
  state: EditorState,
  pos: number,
  restriction?: EditorBlockRestriction,
  structureConstraint?: KdocStructureConstraint,
): Set<BlockConvertTarget> {
  if (!canEditBlockAt(state, pos)) return new Set();
  return new Set(
    CONVERT_GRID_ENTRIES.map((entry) => entry.target).filter((target) =>
      canConvertBlockAt(state, pos, target, restriction, structureConstraint),
    ),
  );
}

/** 任意深度：原地创建副本并分配全新 blockId。 */
export function duplicateBlockTransaction(
  state: EditorState,
  pos: number,
  idGen: () => string = newBlockId,
): Transaction | null {
  const node = safeNodeAt(state.doc, pos);
  if (!node) return null;
  if (!canInsertAtPos(state, pos, "after")) return null;
  const fresh = (value: JSONContent): JSONContent => ({
    ...value,
    ...(value.attrs?.id ? { attrs: { ...value.attrs, id: idGen() } } : {}),
    ...(value.content ? { content: value.content.map(fresh) } : {}),
  });
  let duplicated: ProseMirrorNode;
  try {
    duplicated = state.schema.nodeFromJSON(fresh(node.toJSON() as JSONContent));
  } catch {
    return null;
  }
  const insertAt = pos + node.nodeSize;
  const tr = state.tr.insert(insertAt, duplicated);
  selectBlockInTransaction(tr, insertAt, insertAt + duplicated.nodeSize, 1);
  return tr;
}

/** 任意深度：判定当前块在直接父容器内是否可上移/下移。 */
export function canMoveBlockAt(
  doc: ProseMirrorNode,
  pos: number,
  direction: "up" | "down",
): boolean {
  const node = safeNodeAt(doc, pos);
  if (!node) return false;
  const $pos = doc.resolve(pos);
  if (!NON_EMPTY_CONTAINER_PARENTS.has($pos.parent.type.name)) {
    return false;
  }
  const index = $pos.index();
  return direction === "up" ? index > 0 : index < $pos.parent.childCount - 1;
}

/** 任意深度：在直接父容器内将指定块上移或下移一位并保留选中焦点。 */
export function moveBlockTransaction(
  state: EditorState,
  pos: number,
  direction: "up" | "down",
): Transaction | null {
  const node = safeNodeAt(state.doc, pos);
  if (!node) return null;
  if (!canMoveBlockPermissionAt(state, pos)) return null;
  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;
  if (!NON_EMPTY_CONTAINER_PARENTS.has(parent.type.name)) return null;
  const index = $pos.index();
  if (direction === "up" && index <= 0) return null;
  if (direction === "down" && index >= parent.childCount - 1) return null;

  const inNode =
    state.selection.from >= pos && state.selection.from < pos + node.nodeSize;
  const relOffset = inNode ? Math.max(1, state.selection.from - pos) : 1;

  const tr = state.tr;
  const destPos =
    direction === "up"
      ? pos - parent.child(index - 1).nodeSize
      : pos + parent.child(index + 1).nodeSize;
  tr.delete(pos, pos + node.nodeSize).insert(destPos, node);
  const parentId =
    $pos.depth > 0 && typeof parent.attrs?.id === "string"
      ? parent.attrs.id
      : null;
  const moveMeta: BlockPermissionMoveMeta = {
    kind: "move",
    sourceBlockId: typeof node.attrs?.id === "string" ? node.attrs.id : null,
    sourceParentId: parentId,
    targetParentId: parentId,
    targetIndex: direction === "up" ? index - 1 : index + 1,
  };
  tr.setMeta(BLOCK_PERMISSION_MOVE_META, moveMeta);
  selectBlockInTransaction(tr, destPos, destPos + node.nodeSize, relOffset);
  return tr;
}

/** 将单个块节点序列化为剪贴板可用的 HTML 与纯文本。 */
export function serializeBlockForClipboard(
  editor: Editor,
  node: ProseMirrorNode,
): { html: string; text: string } {
  const text = node.textContent || (node.isAtom ? `[${node.type.name}]` : "");
  if (typeof document === "undefined") {
    return { html: "", text };
  }
  const container = document.createElement("div");
  const fragment = DOMSerializer.fromSchema(editor.schema).serializeFragment(
    Fragment.from(node),
  );
  container.appendChild(fragment);
  return { html: container.innerHTML, text };
}

/** 把指定位置的顶层块写入系统剪贴板（优先 HTML + 纯文本，降级纯文本）。 */
export async function copyBlockToClipboard(
  editor: Editor,
  pos: number,
): Promise<boolean> {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return false;
  const { html, text } = serializeBlockForClipboard(editor, node);
  const clipboard =
    typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!clipboard) return false;
  try {
    if (html && typeof ClipboardItem !== "undefined" && clipboard.write) {
      await clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]);
      return true;
    }
    if (clipboard.writeText) {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    try {
      if (clipboard.writeText) {
        await clipboard.writeText(text);
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}
