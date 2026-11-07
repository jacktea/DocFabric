import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * P2-T021 block-link highlight. The flash lives in the EDITOR STATE as a node
 * decoration keyed by the stable block id — never in the document JSON and
 * never as a hand-maintained DOM class, because ProseMirror redraws block DOM
 * nodes on view attach, editor re-creations and doc resets and would silently
 * wipe a class. A decoration survives every redraw by construction and moves
 * with the block when the document changes.
 */

export const blockHighlightKey = new PluginKey("blockHighlight");

export interface BlockHighlightState {
  blockId: string | null;
}

export const blockHighlightPlugin = () =>
  new Plugin({
    key: blockHighlightKey,
    state: {
      init: (): BlockHighlightState => ({ blockId: null }),
      apply(tr, value): BlockHighlightState {
        const next = tr.getMeta(blockHighlightKey) as
          | BlockHighlightState
          | undefined;
        return next ?? value;
      },
    },
    props: {
      decorations: blockHighlightDecorations,
    },
  });

/** The node decoration for the highlighted block, resolved fresh per state. */
export function blockHighlightDecorations(state: EditorState): DecorationSet {
  const { blockId } = blockHighlightKey.getState(state) ?? { blockId: null };
  if (!blockId) return DecorationSet.empty;
  let match: { from: number; to: number } | null = null;
  state.doc.descendants((node, pos) => {
    if (match === null && node.attrs.id === blockId) {
      match = { from: pos, to: pos + node.nodeSize };
      return false;
    }
    return true;
  });
  if (match === null) return DecorationSet.empty;
  const range = match as { from: number; to: number };
  return DecorationSet.create(
    state.doc,
    // The class attribute is merged with the node's own classes by PM.
    [Decoration.node(range.from, range.to, { class: "block-highlight" })],
  );
}
