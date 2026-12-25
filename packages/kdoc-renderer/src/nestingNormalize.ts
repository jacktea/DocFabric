// Pure-TS P2-E28 container nesting normalization for KDoc nodes.
// Mirrors packages/kdoc-tiptap/src/nesting.mjs and
// packages/kdoc-editor/src/core/nestingPolicy.ts without any Tiptap dependency.

import type { KDocNode } from "./types.ts";

export const MAX_STRUCTURAL_NESTING_DEPTH = 3;

export const STRUCTURAL_CONTAINERS: ReadonlySet<string> = new Set([
  "details",
  "tabs",
  "callout",
  "steps",
  "table",
  "blockquote",
  "columns",
]);

const NON_EMPTY_CONTAINER_PARENTS: ReadonlySet<string> = new Set([
  "section",
  "details",
  "tab",
  "column",
  "callout",
  "step",
  "tableCell",
  "tableHeader",
  "blockquote",
  "listItem",
  "taskItem",
]);

const DROP_IF_EMPTY: ReadonlySet<string> = new Set([
  "columns",
  "table",
  "tableRow",
  "tabs",
  "steps",
  "bulletList",
  "orderedList",
  "taskList",
]);

export type NestingFlattenCode =
  | "nested_table_flattened"
  | "nested_tabs_flattened"
  | "nested_columns_flattened"
  | "columns_in_table_flattened"
  | "max_nesting_depth_flattened";

export interface NestingNormalizeContext {
  inTable: boolean;
  inTabs: boolean;
  inColumns: boolean;
  structuralDepth: number;
  parentType: string;
}

export interface NestingFlattenEvent {
  code: NestingFlattenCode;
  tag: string;
  detail: string;
}

function boldParagraph(
  text: string,
  allocateId: () => string,
): KDocNode | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  return {
    type: "paragraph",
    id: allocateId(),
    content: [
      {
        type: "text",
        text: trimmed,
        marks: [{ type: "bold" }],
      },
    ],
  };
}

function flattenContainer(
  node: KDocNode,
  ctx: NestingNormalizeContext,
  allocateId: () => string,
  events: NestingFlattenEvent[],
): KDocNode[] {
  const out: KDocNode[] = [];
  if (node.type === "details") {
    const summary =
      typeof node.attrs?.summary === "string" ? node.attrs.summary : "";
    const heading = boldParagraph(summary, allocateId);
    if (heading) out.push(heading);
  } else if (node.type === "tab") {
    const label = typeof node.attrs?.label === "string" ? node.attrs.label : "";
    const heading = boldParagraph(label, allocateId);
    if (heading) out.push(heading);
  }

  for (const child of node.content ?? []) {
    if (
      node.type === "table" &&
      (child.type === "tableRow" ||
        child.type === "tableCell" ||
        child.type === "tableHeader")
    ) {
      out.push(...flattenContainer(child, ctx, allocateId, events));
    } else if (
      node.type === "tableRow" &&
      (child.type === "tableCell" || child.type === "tableHeader")
    ) {
      out.push(...flattenContainer(child, ctx, allocateId, events));
    } else if (node.type === "tabs" && child.type === "tab") {
      out.push(...flattenContainer(child, ctx, allocateId, events));
    } else if (node.type === "columns" && child.type === "column") {
      out.push(...flattenContainer(child, ctx, allocateId, events));
    } else if (node.type === "steps" && child.type === "step") {
      out.push(...flattenContainer(child, ctx, allocateId, events));
    } else if (
      (node.type === "bulletList" || node.type === "orderedList") &&
      child.type === "listItem"
    ) {
      out.push(...flattenContainer(child, ctx, allocateId, events));
    } else if (node.type === "taskList" && child.type === "taskItem") {
      out.push(...flattenContainer(child, ctx, allocateId, events));
    } else {
      out.push(...normalizeNode(child, ctx, allocateId, events));
    }
  }
  return out;
}

function normalizeNode(
  node: KDocNode,
  ctx: NestingNormalizeContext,
  allocateId: () => string,
  events: NestingFlattenEvent[],
): KDocNode[] {
  const type = node.type;
  const isStructural = STRUCTURAL_CONTAINERS.has(type);
  const nextDepth = isStructural
    ? ctx.structuralDepth + 1
    : ctx.structuralDepth;

  const violatesTable = type === "table" && ctx.inTable;
  const violatesTabs = type === "tabs" && ctx.inTabs;
  const violatesColumns = type === "columns" && ctx.inColumns;
  const violatesColumnsInTable = type === "columns" && ctx.inTable;
  const violatesDepth =
    isStructural && nextDepth > MAX_STRUCTURAL_NESTING_DEPTH;

  const isOrphanSubNode =
    (type === "tableRow" && ctx.parentType !== "table") ||
    ((type === "tableCell" || type === "tableHeader") &&
      ctx.parentType !== "tableRow") ||
    (type === "tab" && ctx.parentType !== "tabs") ||
    (type === "column" && ctx.parentType !== "columns") ||
    (type === "step" && ctx.parentType !== "steps") ||
    (type === "listItem" &&
      ctx.parentType !== "bulletList" &&
      ctx.parentType !== "orderedList") ||
    (type === "taskItem" && ctx.parentType !== "taskList");

  if (
    violatesTable ||
    violatesTabs ||
    violatesColumns ||
    violatesColumnsInTable ||
    violatesDepth ||
    isOrphanSubNode
  ) {
    if (violatesTable) {
      events.push({
        code: "nested_table_flattened",
        tag: "table",
        detail: "Nested table flattened per P2-E28 nesting policy",
      });
    } else if (violatesTabs) {
      events.push({
        code: "nested_tabs_flattened",
        tag: "tabs",
        detail: "Nested tabs container flattened per P2-E28 nesting policy",
      });
    } else if (violatesColumns) {
      events.push({
        code: "nested_columns_flattened",
        tag: "columns",
        detail: "Nested columns container flattened per P2-E31 nesting policy",
      });
    } else if (violatesColumnsInTable) {
      events.push({
        code: "columns_in_table_flattened",
        tag: "columns",
        detail: "Columns inside table flattened per P2-E31 nesting policy",
      });
    } else if (violatesDepth) {
      events.push({
        code: "max_nesting_depth_flattened",
        tag: type,
        detail: `Structural container '${type}' exceeded max nesting depth ${MAX_STRUCTURAL_NESTING_DEPTH} and was flattened`,
      });
    }
    return flattenContainer(node, ctx, allocateId, events);
  }

  if (!Array.isArray(node.content)) {
    return [node];
  }

  // Inline children inside textblocks/codeBlocks need no structural nesting check.
  if (type === "paragraph" || type === "heading" || type === "codeBlock") {
    return [node];
  }

  const childCtx: NestingNormalizeContext = {
    inTable: ctx.inTable || type === "table",
    inTabs: ctx.inTabs || type === "tabs",
    inColumns: ctx.inColumns || type === "columns",
    structuralDepth: nextDepth,
    parentType: type,
  };

  const normalizedChildren: KDocNode[] = [];
  for (const child of node.content) {
    normalizedChildren.push(
      ...normalizeNode(child, childCtx, allocateId, events),
    );
  }

  if (normalizedChildren.length === 0) {
    if (NON_EMPTY_CONTAINER_PARENTS.has(type)) {
      normalizedChildren.push({
        type: "paragraph",
        id: allocateId(),
        content: [],
      });
    } else if (DROP_IF_EMPTY.has(type)) {
      return [];
    }
  }

  if (type === "columns") {
    const columnsOnly = normalizedChildren.filter(
      (child) => child.type === "column",
    );
    const nonColumnBlocks = normalizedChildren.filter(
      (child) => child.type !== "column",
    );
    if (columnsOnly.length < 2) {
      return [
        ...columnsOnly.flatMap((col) => col.content ?? []),
        ...nonColumnBlocks,
      ];
    }
    const capped = columnsOnly.slice(0, 6).map((col) => ({
      ...col,
      content: [...(col.content ?? [])],
    }));
    for (const extraCol of columnsOnly.slice(6)) {
      capped[5].content.push(...(extraCol.content ?? []));
    }
    if (nonColumnBlocks.length > 0) {
      capped[capped.length - 1].content.push(...nonColumnBlocks);
    }
    return [{ ...node, content: capped }];
  }

  return [{ ...node, content: normalizedChildren }];
}

export function normalizeKdocNesting(
  nodes: readonly KDocNode[],
  allocateId: () => string,
): { nodes: KDocNode[]; events: NestingFlattenEvent[] } {
  const events: NestingFlattenEvent[] = [];
  const rootCtx: NestingNormalizeContext = {
    inTable: false,
    inTabs: false,
    inColumns: false,
    structuralDepth: 0,
    parentType: "document",
  };
  const out: KDocNode[] = [];
  for (const node of nodes) {
    out.push(...normalizeNode(node, rootCtx, allocateId, events));
  }
  return { nodes: out, events };
}
