// 插入锚点视图高亮插件（P2-T128）：点击容器内或顶层 `+` 打开插入菜单期间，
// 在目标空段落渲染轻量视图层占位反馈（纯 ProseMirror Decoration，不写 KDoc）。

import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { safeNodeAt } from "./blockRail.ts";

export const insertAnchorHighlightKey = new PluginKey<number | null>(
  "kdoc-insert-anchor-highlight",
);

export const insertAnchorHighlightPlugin = () =>
  new Plugin<number | null>({
    key: insertAnchorHighlightKey,
    state: {
      init: () => null,
      apply(tr, value) {
        const meta = tr.getMeta(insertAnchorHighlightKey);
        if (meta !== undefined) {
          return typeof meta === "number" ? meta : null;
        }
        if (value === null || !tr.docChanged) return value;
        const mapped = tr.mapping.map(value, 1);
        return mapped >= 0 && mapped < tr.doc.content.size ? mapped : null;
      },
    },
    props: {
      decorations(state: EditorState) {
        const pos = insertAnchorHighlightKey.getState(state);
        if (typeof pos !== "number") return DecorationSet.empty;
        const node = safeNodeAt(state.doc, pos);
        if (!node) return DecorationSet.empty;
        return DecorationSet.create(state.doc, [
          Decoration.node(pos, pos + node.nodeSize, {
            class: "kdoc-insert-anchor-active",
          }),
        ]);
      },
    },
  });

export function setInsertAnchorHighlight(
  editorOrView: Editor | EditorView | null | undefined,
  pos: number | null,
): void {
  if (!editorOrView) return;
  const view =
    "view" in editorOrView
      ? (editorOrView as Editor).view
      : (editorOrView as EditorView);
  if (!view || (editorOrView as Editor).isDestroyed) return;
  const current = insertAnchorHighlightKey.getState(view.state) ?? null;
  if (current === pos) return;
  view.dispatch(view.state.tr.setMeta(insertAnchorHighlightKey, pos));
}
