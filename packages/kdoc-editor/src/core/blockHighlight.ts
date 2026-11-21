import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { InlineHighlightTarget } from "./blockLink.ts";

/**
 * P2-T021 block-link highlight. The flash lives in the EDITOR STATE as a node
 * decoration keyed by the stable block id — never in the document JSON and
 * never as a hand-maintained DOM class, because ProseMirror redraws block DOM
 * nodes on view attach, editor re-creations and doc resets and would silently
 * wipe a class. A decoration survives every redraw by construction and moves
 * with the block when the document changes.
 *
 * P8-T008 adds the inline layer: during the same flash window the editor can
 * also highlight the exact text range (link mark `href === '#' + targetId`)
 * or inline node (`documentRef` attrs matching documentId/anchor) that
 * carries the located reference inside that block. Still view-layer only —
 * inline decorations never touch the KDoc JSON and are cleared with the
 * block flash after 2.6s.
 */

export const blockHighlightKey = new PluginKey("blockHighlight");

export interface BlockHighlightState {
  blockId: string | null;
  inline: InlineHighlightTarget | null;
}

export const blockHighlightPlugin = () =>
  new Plugin({
    key: blockHighlightKey,
    state: {
      init: (): BlockHighlightState => ({ blockId: null, inline: null }),
      apply(tr, value): BlockHighlightState {
        const next = tr.getMeta(blockHighlightKey) as
          BlockHighlightState | undefined;
        return next ?? value;
      },
    },
    props: {
      decorations: blockHighlightDecorations,
    },
  });

/** The node decoration for the highlighted block, resolved fresh per state. */
export function blockHighlightDecorations(state: EditorState): DecorationSet {
  const state0 = blockHighlightKey.getState(state) as BlockHighlightState;
  const { blockId, inline } = state0 ?? { blockId: null, inline: null };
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
  const decorations = [
    // The class attribute is merged with the node's own classes by PM.
    Decoration.node(range.from, range.to, { class: "block-highlight" }),
  ];
  if (inline) {
    for (const inlineRange of inlineHighlightRanges(state, range, inline)) {
      decorations.push(
        Decoration.inline(inlineRange.from, inlineRange.to, {
          class: "block-inline-highlight",
        }),
      );
    }
  }
  return DecorationSet.create(state.doc, decorations);
}

/**
 * Text ranges / inline nodes inside the flashing block that carry the target
 * reference. No match inside the block (edited away, wrong type, drifted
 * target) yields an empty list — the locate flow falls back to the plain
 * block highlight instead of erroring.
 */
function inlineHighlightRanges(
  state: EditorState,
  block: { from: number; to: number },
  target: InlineHighlightTarget,
): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  state.doc.nodesBetween(block.from, block.to, (node, pos) => {
    if (target.referenceType === "block_link") {
      const href = node.marks.find((mark) => mark.type.name === "link")?.attrs
        ?.href;
      if (typeof href === "string" && href === `#${target.targetId}`) {
        ranges.push({ from: pos, to: pos + node.nodeSize });
      }
      return true;
    }
    if (node.type.name === "documentRef") {
      // The schema's documentRef is a block atom: when it IS the located
      // block (health sets issue.blockId to the documentRef's own id) the
      // node decoration above already marks the whole card, so an inline
      // layer over the same extent would be redundant. Only a documentRef
      // nested inside a larger container block gets the inline layer.
      if (pos === block.from && pos + node.nodeSize === block.to) return true;
      const documentId = node.attrs?.documentId;
      const anchor = node.attrs?.blockId;
      if (
        documentId === target.targetId &&
        (!target.anchor || anchor === target.anchor)
      ) {
        ranges.push({ from: pos, to: pos + node.nodeSize });
      }
    }
    return true;
  });
  return ranges;
}
