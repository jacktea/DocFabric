// ProseMirror 语法高亮插件：基于 @docfabric/kdoc-renderer 的同步 Prism 分词器，
// 为编辑态与只读态 codeBlock 生成 Decoration.inline(tok-*)，不改动文档结构与 Marks。
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { tokenizeCode, type CodeToken } from "@docfabric/kdoc-renderer";

const codeHighlightKey = new PluginKey<DecorationSet>("kdocCodeHighlight");

const tokenCache = new WeakMap<
  ProseMirrorNode,
  { language: string; tokens: CodeToken[] }
>();

function tokensForCodeBlock(node: ProseMirrorNode): CodeToken[] {
  const language =
    typeof node.attrs.language === "string" ? node.attrs.language : "";
  const cached = tokenCache.get(node);
  if (cached && cached.language === language) {
    return cached.tokens;
  }
  const tokens = tokenizeCode(node.textContent, language);
  tokenCache.set(node, { language, tokens });
  return tokens;
}

function buildCodeDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") {
      return true;
    }
    const maxLen = node.content.size;
    if (maxLen <= 0) return false;
    const tokens = tokensForCodeBlock(node);
    const base = pos + 1;
    for (const tok of tokens) {
      const from = Math.max(0, Math.min(tok.from, maxLen));
      const to = Math.max(from, Math.min(tok.to, maxLen));
      if (to > from) {
        decorations.push(
          Decoration.inline(base + from, base + to, {
            class: `tok-${tok.kind}`,
          }),
        );
      }
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

export function codeHighlightPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: codeHighlightKey,
    state: {
      init: (_config, state) => buildCodeDecorations(state.doc),
      apply: (tr, prev, _oldState, newState) => {
        if (!tr.docChanged) {
          return prev.map(tr.mapping, tr.doc);
        }
        return buildCodeDecorations(newState.doc);
      },
    },
    props: {
      decorations(state) {
        return codeHighlightKey.getState(state);
      },
    },
  });
}
