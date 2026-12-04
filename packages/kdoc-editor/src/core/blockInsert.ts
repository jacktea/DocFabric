// 共享块插入（P5 修正）：FAQ 答案编辑器与文档编辑器走同一实现。
//
// 根因：`insertContentAt` 对原子块（image/documentRef/attachment/分隔线…）
// 结束后会用 `Selection.near(end, -1)` 定位光标；文档末尾没有后续文本块时，
// 该定位落在原子块的 NodeSelection 上——用户继续输入会把刚插入的图片替换掉，
// 且图片之后没有可落光标的段落，表现为"插入图片后无法继续插入内容"。
// 这里在原子块后补一个同级空段落（或把光标放进紧邻的文本块），非原子块保持
// 原有 near(-1) 语义。
import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { newBlockId } from "./extensions.ts";
import { insertRangeAt } from "./insertAnchor.ts";

/** 选区所在的顶层块位置（块级转换与插入锚点共用）。 */
export function selectionBlockPos(editor: Editor): number {
  const { $from } = editor.state.selection;
  return $from.depth > 0 ? $from.before(1) : $from.pos;
}

/**
 * 生成插入事务（纯逻辑，DOM-less 可测）：
 * - 空段落原位替换、其余插到锚块之后（与 insertRangeAt 一致）；
 * - 原子块插入后若后面没有文本块，同级追加空段落并把光标放进去；
 * - 非原子块保持 insertContentAt 的 `TextSelection.near(end, -1)` 行为。
 * 内容不符合 schema 时返回 null（调用方不产生半截文档）。
 */
export function planBlockInsert(
  state: EditorState,
  pos: number,
  content: JSONContent | readonly JSONContent[],
  paragraphId: () => string = newBlockId,
  forceAfter = false,
): Transaction | null {
  let nodes: ProseMirrorNode[];
  try {
    nodes = (Array.isArray(content) ? [...content] : [content]).map((json) =>
      state.schema.nodeFromJSON(json),
    );
  } catch {
    return null;
  }
  if (nodes.length === 0) return null;
  const range = insertRangeAt(state.doc, pos, forceAfter);
  const tr = state.tr;
  tr.replaceWith(range.from, range.to, nodes);
  const insertedEnd =
    range.from + nodes.reduce((size, node) => size + node.nodeSize, 0);
  const last = nodes[nodes.length - 1];
  if (!last.isAtom) {
    tr.setSelection(TextSelection.near(tr.doc.resolve(insertedEnd), -1));
    return tr;
  }
  const next = tr.doc.nodeAt(insertedEnd);
  if (!next?.isTextblock) {
    tr.insert(
      insertedEnd,
      state.schema.nodes.paragraph.create({ id: paragraphId() }),
    );
  }
  if (
    last.type.name === "mathBlock" ||
    last.type.name === "mermaidBlock" ||
    last.type.name === "drawingBlock"
  ) {
    tr.setSelection(NodeSelection.create(tr.doc, insertedEnd - last.nodeSize));
    return tr;
  }
  // Atom blocks at the very end append a trailing paragraph; clamp the caret
  // to the current document so the stored history bookmark can never point
  // past a shorter restored document on undo.
  const selectionPos = Math.min(insertedEnd + 1, tr.doc.content.size);
  tr.setSelection(TextSelection.near(tr.doc.resolve(selectionPos), 1));
  return tr;
}

/** 编辑入口：按当前选区（或显式锚点）插入块并聚焦。 */
export function insertKdocBlock(
  editor: Editor,
  content: JSONContent | readonly JSONContent[],
  pos: number = selectionBlockPos(editor),
  forceAfter = false,
): boolean {
  const tr = planBlockInsert(
    editor.state,
    pos,
    content,
    newBlockId,
    forceAfter,
  );
  if (!tr) return false;
  const last = Array.isArray(content) ? content[content.length - 1] : content;
  const isEmptyAutoOpenLeaf =
    (last?.type === "mathBlock" &&
      (typeof last.attrs?.latex !== "string" || !last.attrs.latex.trim())) ||
    (last?.type === "mermaidBlock" &&
      (typeof last.attrs?.code !== "string" || !last.attrs.code.trim()));
  editor.view.dispatch(tr.scrollIntoView());
  if (!isEmptyAutoOpenLeaf) {
    editor.commands.focus();
  }
  return true;
}
