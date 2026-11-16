// Called after structural validation. Pointers identify the first mark in an
// occurrence or the exact later mark that violates the occurrence contract.

/** @typedef {{type: string, id?: string, content?: Node[], marks?: Mark[]}} Node */
/** @typedef {{type: string, attrs?: Record<string, unknown>}} Mark */
/** @typedef {{occurrenceId: string, documentId: string, blockId?: string}} LinkAttrs */
/** @typedef {LinkAttrs & {sourceBlockId: string, pointer: string}} Occurrence */

/** @param {unknown} document */
export function inspectDocumentLinks(document) {
  /** @type {Map<string, Occurrence>} */
  const occurrences = new Map();
  /** @type {{path: string, code: string, message: string}[]} */
  const issues = [];

  /** @param {Node} node @param {string} path */
  function walk(node, path) {
    /** @type {Occurrence | undefined} */
    let previous;
    node.content?.forEach((child, childIndex) => {
      const childPath = path + "/content/" + childIndex;
      const marks = child.marks ?? [];
      const index = marks.findIndex((mark) => mark.type === "documentLink");
      const attrs = /** @type {LinkAttrs | undefined} */ (marks[index]?.attrs);
      if (node.id && attrs) {
        const pointer = childPath + "/marks/" + index;
        const { occurrenceId, documentId, blockId } = attrs;
        const seen = occurrences.get(occurrenceId);
        if (
          marks.some(
            (mark, i) =>
              mark.type === "link" ||
              (mark.type === "documentLink" && i !== index),
          )
        ) {
          issues.push({
            path: pointer,
            code: "document_link_overlap",
            message: "text cannot carry overlapping links",
          });
        }
        if (!seen) {
          occurrences.set(occurrenceId, {
            ...attrs,
            sourceBlockId: node.id,
            pointer,
          });
        } else if (
          previous !== seen ||
          seen.documentId !== documentId ||
          seen.blockId !== blockId
        ) {
          issues.push({
            path: pointer + "/attrs/occurrenceId",
            code: "document_link_occurrence",
            message:
              "document link ID must identify one contiguous range with one target",
          });
        }
        previous = occurrences.get(occurrenceId);
      } else {
        previous = undefined;
      }
      walk(child, childPath);
    });
  }

  walk(/** @type {Node} */ (document), "");
  return { occurrences, issues };
}
