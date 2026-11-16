// The scanner runs on a structurally valid KDoc V2 body. A reader locator
// addresses the first projected text run (or the replacement paragraph).
/** @param {any} body */
export function inspectCrossSiteDocumentLinks(body) {
  /** @type {Map<string, any>} */
  const ranges = new Map();
  /** @type {any[]} */
  const links = [];
  /** @type {{path:string, code:string, message:string}[]} */
  const issues = [];

  /** @param {any} node @param {string} path */
  function walk(node, path) {
    if (node.type === "crossSiteDocumentRef") {
      const { label: _label, ...target } = node.attrs;
      links.push({
        sourceBlockId: node.id,
        pointer: path,
        readerPointer: path,
        target,
      });
    }
    let previous = "";
    for (const [i, child] of (node.content ?? []).entries()) {
      const childPath = path + "/content/" + i;
      const marks = child.marks ?? [];
      const index = marks.findIndex(
        /** @param {any} mark */ (mark) =>
          mark.type === "crossSiteDocumentLink",
      );
      if (index < 0) {
        previous = "";
      } else {
        const { occurrenceId, ...target } = marks[index].attrs;
        const pointer = childPath + "/marks/" + index;
        if (
          marks.some(
            /** @param {any} mark @param {number} j */ (mark, j) =>
              j !== index &&
              ["link", "documentLink", "crossSiteDocumentLink"].includes(
                mark.type,
              ),
          )
        ) {
          issues.push({
            path: pointer,
            code: "cross_site_link_overlap",
            message: "text cannot carry overlapping links",
          });
        }
        const seen = ranges.get(occurrenceId);
        if (!seen) {
          const link = {
            sourceBlockId: node.id,
            occurrenceId,
            pointer,
            readerPointer: childPath,
            runCount: 1,
            target,
          };
          links.push(link);
          ranges.set(occurrenceId, link);
        } else if (
          previous !== occurrenceId ||
          seen.target.siteId !== target.siteId ||
          seen.target.documentId !== target.documentId ||
          seen.target.blockId !== target.blockId
        ) {
          issues.push({
            path: pointer + "/attrs/occurrenceId",
            code: "cross_site_link_occurrence",
            message:
              "cross-site link ID must identify one contiguous range with one target",
          });
        } else {
          seen.runCount++;
        }
        previous = occurrenceId;
      }
      walk(child, childPath);
    }
  }

  walk(body, "");
  return { links, issues };
}

// Derive a separate text-only view. Never use this result as an editorial
// update. V2 authoring nodes remain in the original source.
/** @param {any} body */
export function projectCrossSiteBody(body) {
  if (body.version === 1) return structuredClone(body);
  /** @param {any} node @returns {any} */
  function project(node) {
    if (node.type === "crossSiteDocumentRef") {
      return {
        type: "paragraph",
        id: node.id,
        content: [{ type: "text", text: node.attrs.label }],
      };
    }
    const copy = { ...node };
    if (node.content) copy.content = node.content.map(project);
    if (
      node.marks?.some(
        /** @param {any} mark */ (mark) =>
          mark.type === "crossSiteDocumentLink",
      )
    ) {
      const marks = node.marks.filter(
        /** @param {any} mark */ (mark) =>
          mark.type !== "crossSiteDocumentLink",
      );
      if (marks.length) copy.marks = marks;
      else delete copy.marks;
    }
    return copy;
  }
  return { ...project(structuredClone(body)), version: 1 };
}
