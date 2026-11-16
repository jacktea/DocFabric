// KDoc V2 semantic scan (P3-T019). Mirrors the Go and Node rule sets: one
// occurrence identifies one contiguous non-empty run range with one explicit
// Site + Document target, and no text may carry overlapping links of any kind.

/** @typedef {{type: string, id?: string, content?: Node[], marks?: Mark[]}} Node */
/** @typedef {{type: string, attrs?: Record<string, unknown>}} Mark */
/** @typedef {{occurrenceId: string, siteId: string, documentId: string, blockId?: string}} LinkAttrs */
/** @typedef {LinkAttrs & {sourceBlockId: string, pointer: string}} Occurrence */

/** @param {unknown} document */
export function inspectCrossSiteDocumentLinks(document) {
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
      const index = marks.findIndex(
        (mark) => mark.type === "crossSiteDocumentLink",
      );
      const attrs = /** @type {LinkAttrs | undefined} */ (marks[index]?.attrs);
      if (node.id && attrs) {
        const pointer = childPath + "/marks/" + index;
        const { occurrenceId, siteId, documentId, blockId } = attrs;
        const seen = occurrences.get(occurrenceId);
        if (
          marks.some(
            (mark, i) =>
              mark.type === "link" ||
              mark.type === "documentLink" ||
              (mark.type === "crossSiteDocumentLink" && i !== index),
          )
        ) {
          issues.push({
            path: pointer,
            code: "cross_site_link_overlap",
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
          seen.siteId !== siteId ||
          seen.documentId !== documentId ||
          seen.blockId !== blockId
        ) {
          issues.push({
            path: pointer + "/attrs/occurrenceId",
            code: "cross_site_link_occurrence",
            message:
              "cross-site link ID must identify one contiguous range with one target",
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
