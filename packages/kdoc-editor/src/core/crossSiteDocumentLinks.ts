import { closeHistory } from "@tiptap/pm/history";
import type { Mark, Node } from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { shortId } from "./shortId.ts";

export interface CrossSiteDocumentTarget {
  siteId: string;
  documentId: string;
  blockId?: string;
}

/** Block reference target: the author-maintained label travels with the block. */
export interface CrossSiteDocumentRefTarget extends CrossSiteDocumentTarget {
  label: string;
}

export interface CrossSiteDocumentLinkRequest {
  replacing: boolean;
  apply(target: CrossSiteDocumentTarget): void;
}

const markName = "crossSiteDocumentLink";
const newOccurrence = () => `xlink_${shortId()}`;
const linkMark = (node: Node): Mark | undefined =>
  node.marks.find((mark) => mark.type.name === markName);

/**
 * The cross-site inline selection mirrors the V1 document link: one contiguous
 * range in one textblock, no overlapping link of any kind, and an existing
 * occurrence expands to its full range. Author text runs stay untouched.
 */
export function crossSiteDocumentLinkSelection(state: EditorState) {
  const { selection, schema } = state;
  const { $from, $to, from, to } = selection;
  const type = schema.marks[markName];
  if (
    !type ||
    !(selection instanceof TextSelection) ||
    !$from.sameParent($to) ||
    !$from.parent.isTextblock ||
    !$from.parent.type.allowsMarkType(type)
  )
    return null;
  const runs: { from: number; to: number; node: Node; link?: Mark }[] = [];
  $from.parent.forEach((node, offset) => {
    const start = $from.start() + offset;
    runs.push({
      from: start,
      to: start + node.nodeSize,
      node,
      link: linkMark(node),
    });
  });
  const selected = runs.filter((run) => run.to > from && run.from < to);
  const first = selected[0];
  if (
    !first ||
    selected.some(
      ({ node, link }) =>
        !node.isText ||
        node.marks.some(
          (mark) =>
            mark.type.name === "link" || mark.type.name === "documentLink",
        ) ||
        first.link?.attrs.occurrenceId !== link?.attrs.occurrenceId,
    )
  )
    return null;
  if (!first.link) return from === to ? null : { from, to };
  const occurrenceId = first.link.attrs.occurrenceId as string;
  const linked = runs.filter(
    ({ link }) => link?.attrs.occurrenceId === occurrenceId,
  );
  return { from: linked[0]!.from, to: linked.at(-1)!.to, occurrenceId };
}

export function crossSiteDocumentLinkRequest(
  view: EditorView,
): CrossSiteDocumentLinkRequest | null {
  const { state } = view;
  const range = crossSiteDocumentLinkSelection(state);
  if (!range) return null;
  const doc = state.doc;
  return {
    replacing: Boolean(range.occurrenceId),
    apply(target) {
      // A remote reload or an intervening edit invalidates the pending range.
      if (view.isDestroyed || !view.editable || view.state.doc !== doc) return;
      const type = view.state.schema.marks[markName];
      view.dispatch(
        closeHistory(view.state.tr).addMark(
          range.from,
          range.to,
          type.create({
            occurrenceId: range.occurrenceId ?? newOccurrence(),
            ...target,
          }),
        ),
      );
      view.focus();
    },
  };
}

export function removeCrossSiteDocumentLink(view: EditorView) {
  const range = crossSiteDocumentLinkSelection(view.state);
  if (!range?.occurrenceId) return;
  view.dispatch(
    closeHistory(view.state.tr).removeMark(
      range.from,
      range.to,
      view.state.schema.marks[markName],
    ),
  );
  view.focus();
}

// Textblock splits and non-text inline insertions can separate an occurrence.
// Put the new IDs into history with the edit that created the new ranges.
export function repairCrossSiteDocumentLinkRanges(state: EditorState) {
  const transaction = state.tr;
  const seen = new Set<string>();
  state.doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    let previous: Mark | undefined;
    let replacement: Mark | undefined;
    block.forEach((node, offset) => {
      const link = linkMark(node);
      if (!link || !previous || !link.eq(previous)) {
        replacement = undefined;
        if (link) {
          const { occurrenceId } = link.attrs;
          if (seen.has(occurrenceId))
            replacement = link.type.create({
              ...link.attrs,
              occurrenceId: newOccurrence(),
            });
          seen.add(occurrenceId);
        }
      }
      previous = link;
      if (replacement) {
        const from = pos + 1 + offset;
        transaction.addMark(from, from + node.nodeSize, replacement);
      }
    });
    return false;
  });
  return transaction;
}
