import { Fragment, Slice, type Mark, type Node } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { shortId } from "./shortId.ts";

export interface DocumentLinkTarget {
  documentId: string;
  blockId?: string;
}

export interface DocumentLinkRequest {
  replacing: boolean;
  apply(target: DocumentLinkTarget): void;
}

const markName = "documentLink";
const crossSiteMarkName = "crossSiteDocumentLink";
const newOccurrence = () => `link_${shortId()}`;
const linkMark = (node: Node) =>
  node.marks.find((mark) => mark.type.name === markName);
/** A run may carry at most one link-ish mark; both types stay exclusive. */
const anyLinkMark = (node: Node) =>
  node.marks.find(
    (mark) =>
      mark.type.name === markName || mark.type.name === crossSiteMarkName,
  );

export function documentLinkSelection(state: EditorState) {
  const { selection, schema } = state;
  const { $from, $to, from, to } = selection;
  const type = schema.marks[markName];
  if (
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
            mark.type.name === "link" ||
            // P3-T019: a cross-site occurrence also blocks a V1 document link.
            // A run carries at most one link-ish mark under the V2 contract.
            mark.type.name === crossSiteMarkName,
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

export function documentLinkRequest(
  view: EditorView,
): DocumentLinkRequest | null {
  const { state } = view;
  const range = documentLinkSelection(state);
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

export function removeDocumentLink(view: EditorView) {
  const range = documentLinkSelection(view.state);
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
export function repairDocumentLinkRanges(state: EditorState) {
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

const clipboardType = "application/x-docfabric-document-link";
let clipboard:
  | {
      token: string;
      project: string;
      slice: unknown;
      cutFrom?: EditorView;
      expires: number;
    }
  | undefined;

export function copyDocumentLinks(
  view: EditorView,
  event: ClipboardEvent,
  project: string,
) {
  const data = event.clipboardData;
  const { selection } = view.state;
  if (!data || selection.empty) return false;
  const selectionSlice = selection.content();
  let containsLink = false;
  selectionSlice.content.descendants((node) => {
    if (anyLinkMark(node)) containsLink = true;
  });
  if (!containsLink) return false;
  const cut = event.type === "cut" && view.editable;
  const { dom, text, slice } = view.serializeForClipboard(selectionSlice);
  const token = crypto.randomUUID();
  data.clearData();
  const marker = document.createElement("span");
  marker.dataset.docfabricClipboard = token;
  data.setData("text/html", marker.outerHTML + dom.innerHTML);
  data.setData("text/plain", text);
  data.setData(clipboardType, token);
  clipboard = {
    token,
    project,
    slice: slice.toJSON(),
    expires: Date.now() + 5 * 60_000,
    ...(cut && { cutFrom: view }),
  };
  event.preventDefault();
  if (cut)
    view.dispatch(
      closeHistory(view.state.tr).deleteSelection().scrollIntoView(),
    );
  return true;
}

export function pasteDocumentLinks(
  view: EditorView,
  event: ClipboardEvent,
  project: string,
) {
  const data = event.clipboardData;
  const token =
    data?.getData(clipboardType) ||
    data
      ?.getData("text/html")
      .match(/<span data-docfabric-clipboard="([0-9a-f-]+)"><\/span>/)?.[1];
  const record = clipboard;
  if (
    !record ||
    token !== record.token ||
    project !== record.project ||
    Date.now() > record.expires
  )
    return false;
  try {
    const slice = Slice.fromJSON(view.state.schema, record.slice);
    const existing = new Set<string>();
    view.state.doc.descendants((node) => {
      const link = anyLinkMark(node);
      if (link) existing.add(link.attrs.occurrenceId);
    });
    const copied = new Map<string, string>();
    const rewrite = (node: Node): Node => {
      const link = anyLinkMark(node);
      if (link) {
        const id = link.attrs.occurrenceId as string;
        if (record.cutFrom === view && !existing.has(id)) return node;
        let next = copied.get(id);
        if (!next) {
          next = newOccurrence();
          copied.set(id, next);
        }
        return node.mark(
          link.type
            .create({ ...link.attrs, occurrenceId: next })
            .addToSet(node.marks),
        );
      }
      const children: Node[] = [];
      node.forEach((child) => children.push(rewrite(child)));
      return node.copy(Fragment.fromArray(children));
    };
    const children: Node[] = [];
    slice.content.forEach((node) => children.push(rewrite(node)));
    const content = new Slice(
      Fragment.fromArray(children),
      slice.openStart,
      slice.openEnd,
    );
    view.dispatch(
      closeHistory(view.state.tr).replaceSelection(content).scrollIntoView(),
    );
    delete record.cutFrom;
    return true;
  } catch {
    // Another surface may have a narrower schema (e.g., FAQ). Use the
    // existing sanitized rich-text fallback for unsupported clipboard slices.
    return false;
  }
}
