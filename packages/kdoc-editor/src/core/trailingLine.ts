// 文档底部常驻一行（2026-11-10 用户反馈）。
//
// 问题：最后一块是表格/图片/分隔线等非文本块时，正文下方没有可落点的空行，
// 用户无法在文档末尾继续输入。这里用 widget decoration 渲染一条"虚拟空行"：
// 不写入 KDoc、不触发保存，点击时才在文档末尾插入真正的段落（新块 ID 由
// 调用方注入的工厂生成）。最后一块本身就是空段落时无需显示。
import {
  NodeSelection,
  Plugin,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  canInsertChildAt,
  resolveBlockPermissionAt,
} from "./blockPermission.ts";

const isEmptyParagraph = (
  node:
    { type: { name: string }; content: { size: number } } | null | undefined,
): boolean =>
  Boolean(node && node.type.name === "paragraph" && node.content.size === 0);

function canAppendTrailingBlock(state: EditorState): boolean {
  if (!canInsertChildAt(state, null)) return false;
  const last = state.doc.lastChild;
  if (!last) return true;
  const lastPos = state.doc.content.size - last.nodeSize;
  if (lastPos < 0) return false;
  return resolveBlockPermissionAt(state, lastPos).insertAfter;
}

/**
 * 在事务末尾确保存在一个可操作的空段落块（若末尾已为空段落则不做修改）。
 * 只在文档最后追加节点，严格保持原有选区/操作焦点不跳走。
 */
export function ensureTrailingEditableBlock(
  tr: Transaction,
  newId: () => string,
): boolean {
  if (isEmptyParagraph(tr.doc.lastChild)) return false;
  const paragraph = tr.doc.type.schema.nodes.paragraph?.createAndFill({
    id: newId(),
  });
  if (!paragraph) return false;
  const prevSel = tr.selection;
  const insertPos = tr.doc.content.size;
  tr.insert(insertPos, paragraph);
  if (prevSel instanceof NodeSelection) {
    try {
      tr.setSelection(NodeSelection.create(tr.doc, prevSel.from));
    } catch {
      /* 选区失效时交由 PM 默认映射 */
    }
  } else if (
    prevSel instanceof TextSelection &&
    prevSel.from <= insertPos &&
    prevSel.to <= insertPos
  ) {
    try {
      tr.setSelection(
        TextSelection.create(tr.doc, prevSel.anchor, prevSel.head),
      );
    } catch {
      /* 保持 PM 默认映射 */
    }
  }
  return true;
}

export function trailingLinePlugin(newId: () => string, ensureOnEdit = false) {
  return new Plugin({
    appendTransaction: ensureOnEdit
      ? (transactions, oldState, newState) => {
          if (!transactions.some((t) => t.docChanged)) return null;
          if (transactions.some((t) => Boolean(t.getMeta("history$")))) {
            return null;
          }
          if (!canAppendTrailingBlock(newState)) return null;
          const last = newState.doc.lastChild;
          if (isEmptyParagraph(last)) return null;
          const removedTrailingEmpty =
            isEmptyParagraph(oldState.doc.lastChild) &&
            newState.doc.childCount < oldState.doc.childCount;
          if (removedTrailingEmpty && last?.type.name === "paragraph") {
            return null;
          }
          const tr = newState.tr;
          return ensureTrailingEditableBlock(tr, newId) ? tr : null;
        }
      : undefined,
    props: {
      decorations(state) {
        const { doc } = state;
        if (doc.childCount === 0) return null;
        const last = doc.lastChild;
        if (!last) return null;
        if (last.type.name === "paragraph" && last.content.size === 0)
          return null;
        if (!canAppendTrailingBlock(state)) return null;
        const dom = document.createElement("div");
        dom.className = "kdoc-trailing-line";
        dom.setAttribute("data-kdoc-trailing-line", "");
        dom.setAttribute("aria-hidden", "true");
        dom.contentEditable = "false";
        return DecorationSet.create(doc, [
          Decoration.widget(doc.content.size, dom, { side: 1 }),
        ]);
      },
      handleDOMEvents: {
        mousedown(view, event) {
          const target = event.target as HTMLElement | null;
          if (!view.editable) return false;
          if (!target?.closest("[data-kdoc-trailing-line]")) return false;
          if (!canAppendTrailingBlock(view.state)) return false;
          event.preventDefault();
          const paragraph = view.state.schema.nodes.paragraph?.createAndFill({
            id: newId(),
          });
          if (!paragraph) return true;
          const tr = view.state.tr.insert(
            view.state.doc.content.size,
            paragraph,
          );
          tr.setSelection(
            TextSelection.near(tr.doc.resolve(tr.doc.content.size)),
          );
          view.dispatch(tr.scrollIntoView());
          view.focus();
          return true;
        },
      },
    },
  });
}
