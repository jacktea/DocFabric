// Called after structural validation. Reports P2-T127 / P2-T145 authoring
// nesting semantics (nested_table, nested_tabs, nested_columns,
// columns_in_table, max_nesting_depth) with exact JSON Pointer paths pointing
// at the offending child container node.

export const MAX_STRUCTURAL_NESTING_DEPTH = 3;

export const STRUCTURAL_CONTAINERS = new Set([
  "details",
  "tabs",
  "callout",
  "steps",
  "table",
  "blockquote",
  "columns",
]);

/** @typedef {{type?: string, content?: unknown[]}} Node */
/** @typedef {'nested_table' | 'nested_tabs' | 'nested_columns' | 'columns_in_table' | 'max_nesting_depth'} NestingIssueCode */
/** @typedef {{path: string, code: NestingIssueCode, message: string}} NestingIssue */

/**
 * Inspect structural container nesting constraints on a structurally valid KDoc document.
 * @param {unknown} document
 * @returns {NestingIssue[]}
 */
export function nestingIssues(document) {
  /** @type {NestingIssue[]} */
  const issues = [];

  /**
   * @param {unknown} raw
   * @param {string} path
   * @param {boolean} inTable
   * @param {boolean} inTabs
   * @param {boolean} inColumns
   * @param {number} depth
   */
  function walk(raw, path, inTable, inTabs, inColumns, depth) {
    if (raw === null || typeof raw !== "object") return;
    const node = /** @type {Node} */ (raw);
    const type = typeof node.type === "string" ? node.type : "";
    const nextDepth = STRUCTURAL_CONTAINERS.has(type) ? depth + 1 : depth;

    if (type === "table" && inTable) {
      issues.push({
        path,
        code: "nested_table",
        message: "tables cannot be nested inside another table",
      });
    }
    if (type === "tabs" && inTabs) {
      issues.push({
        path,
        code: "nested_tabs",
        message: "tabs cannot be nested inside another tabs block",
      });
    }
    if (type === "columns" && inColumns) {
      issues.push({
        path,
        code: "nested_columns",
        message: "columns cannot be nested inside another columns block",
      });
    }
    if (type === "columns" && inTable) {
      issues.push({
        path,
        code: "columns_in_table",
        message: "columns cannot be nested inside a table",
      });
    }
    if (
      STRUCTURAL_CONTAINERS.has(type) &&
      nextDepth > MAX_STRUCTURAL_NESTING_DEPTH
    ) {
      issues.push({
        path,
        code: "max_nesting_depth",
        message: `structural containers cannot be nested deeper than ${MAX_STRUCTURAL_NESTING_DEPTH} levels`,
      });
    }

    if (!Array.isArray(node.content)) return;
    const nextInTable = inTable || type === "table";
    const nextInTabs = inTabs || type === "tabs";
    const nextInColumns = inColumns || type === "columns";
    for (let index = 0; index < node.content.length; index += 1) {
      walk(
        node.content[index],
        `${path}/content/${index}`,
        nextInTable,
        nextInTabs,
        nextInColumns,
        nextDepth,
      );
    }
  }

  walk(document, "", false, false, false, 0);
  return issues;
}
