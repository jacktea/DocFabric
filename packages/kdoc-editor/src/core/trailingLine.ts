// 文档底部常驻一行（2026-11-10 用户反馈）。
//
// 问题：最后一块是表格/图片/分隔线等非文本块时，正文下方没有可落点的空行，
// 用户无法在文档末尾继续输入。这里用 widget decoration 渲染一条"虚拟空行"：
// 不写入 KDoc、不触发保存，点击时才在文档末尾插入真正的段落（新块 ID 由
// 调用方注入的工厂生成）。最后一块本身就是空段落时无需显示。
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export function trailingLinePlugin(newId: () => string) {
  return new Plugin({
    props: {
      decorations(state) {
        const { doc } = state;
        if (doc.childCount === 0) return null;
        const last = doc.lastChild;
        if (!last) return null;
        if (last.type.name === "paragraph" && last.content.size === 0)
          return null;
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
