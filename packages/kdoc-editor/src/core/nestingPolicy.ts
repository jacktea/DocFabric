// 纯逻辑嵌套策略模块（P2-T128）：零 DOM 依赖、零现代块轨 UI 耦合，
// 与 P2-T127 三条写时语义规则（packages/kdoc-tiptap/src/nesting.mjs）100% 对齐，
// 并叠加宿主 EditorBlockRestriction（Document / Snippet / FAQ）交集约束。

import type { JSONContent } from "@tiptap/core";
import {
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
  type ResolvedPos,
  type Schema,
} from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import type {
  KdocStructureConstraint,
  KdocStructureInsertContext,
} from "@docfabric/kdoc-tiptap/permissions";
import {
  convertBlock,
  isConvertibleBlock,
  type BlockConvertTarget,
} from "./blockTransform.ts";
import { safeNodeAt } from "./blockRail.ts";
import { newBlockId, type EditorBlockRestriction } from "./extensions.ts";

/** 与 P2-T127 写时规则一致的结构容器最大嵌套深度。 */
export const MAX_STRUCTURAL_NESTING_DEPTH = 3;

/** 与 P2-T127 / P2-T145 写时规则一致的结构容器集合（普通列表不计入深度）。 */
export const STRUCTURAL_CONTAINERS: ReadonlySet<string> = new Set([
  "details",
  "tabs",
  "callout",
  "steps",
  "table",
  "blockquote",
  "columns",
]);

/** 展开态内部允许渲染子块悬浮 `+` 与 `[类型图标 + 6点]` 手柄的容器集合。 */
export const EXPANDED_INNER_CONTAINERS: ReadonlySet<string> = new Set([
  "section",
  "details",
  "tab",
  "column",
  "callout",
  "step",
  "blockquote",
  "tableCell",
  "tableHeader",
]);

/** 删除最后一个子块时必须在同一事务内原地补回空段落的 `block+` / 根父容器集合。 */
export const NON_EMPTY_CONTAINER_PARENTS: ReadonlySet<string> = new Set([
  "doc",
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

export interface AncestorEntry {
  depth: number;
  pos: number;
  type: string;
  node: ProseMirrorNode;
}

export interface NestingContext {
  inTable: boolean;
  inTabs: boolean;
  inColumns: boolean;
  structuralDepth: number;
  ancestors: readonly string[];
}

/** 收集 `$pos` 从外（doc）到内（direct parent）的祖先节点链。 */
export function ancestorsAt($pos: ResolvedPos): AncestorEntry[] {
  const list: AncestorEntry[] = [];
  for (let depth = 0; depth <= $pos.depth; depth += 1) {
    const node = $pos.node(depth);
    list.push({
      depth,
      pos: depth === 0 ? 0 : $pos.before(depth),
      type: node.type.name,
      node,
    });
  }
  return list;
}

/** 计算 `$pos` 祖先链中的结构容器嵌套深度（顶层结构容器内部 = 1）。 */
export function structuralContainerDepth($pos: ResolvedPos): number {
  let depth = 0;
  for (let d = 1; d <= $pos.depth; d += 1) {
    if (STRUCTURAL_CONTAINERS.has($pos.node(d).type.name)) {
      depth += 1;
    }
  }
  return depth;
}

/**
 * 解析文档位置 `pos` 处的祖先嵌套上下文。
 * 当 `pos` 指向文本块内部（如选区光标）或指向父容器内的某块起点时，
 * 统计的祖先结构容器链一致（文本块自身不计入结构容器深度）。
 */
export function resolveNestingContext(
  doc: ProseMirrorNode,
  pos: number,
): NestingContext {
  const size = doc.content.size;
  const clamped = Number.isFinite(pos) ? Math.max(0, Math.min(pos, size)) : 0;
  const $pos = doc.resolve(clamped);
  const ancestors: string[] = [];
  let inTable = false;
  let inTabs = false;
  let inColumns = false;
  let structuralDepth = 0;
  for (let d = 1; d <= $pos.depth; d += 1) {
    const type = $pos.node(d).type.name;
    ancestors.push(type);
    if (type === "table") inTable = true;
    if (type === "tabs") inTabs = true;
    if (type === "columns") inColumns = true;
    if (STRUCTURAL_CONTAINERS.has(type)) structuralDepth += 1;
  }
  return { inTable, inTabs, inColumns, structuralDepth, ancestors };
}

/** 将插入菜单/斜杠项的 kind 映射到 KDoc/Tiptap 底层节点名。 */
export function kindToNodeType(kind: string): string {
  if (/^heading-\d$/.test(kind)) return "heading";
  if (/^columns-[2-6]$/.test(kind)) return "columns";
  if (kind === "image-upload") return "image";
  return kind;
}

const LEAF_NODE_TYPES = new Set([
  "image",
  "attachment",
  "snippetRef",
  "documentRef",
  "apiRef",
  "embed",
  "mathBlock",
  "mermaidBlock",
  "drawingBlock",
]);

/** 校验目标插入类型是否同时被 Schema 与宿主 `EditorBlockRestriction` 允许。 */
export function isKindAllowedByRestriction(
  kind: string,
  restriction?: EditorBlockRestriction,
  schema?: Schema,
): boolean {
  if (kind === "ai") return true;
  const nodeType = kindToNodeType(kind);
  if (schema && !schema.nodes[nodeType]) return false;

  if (nodeType === "horizontalRule") {
    return restriction?.allowHorizontalRule !== false;
  }
  if (nodeType === "inlineMath") {
    return !schema || Boolean(schema.nodes.inlineMath);
  }
  if (LEAF_NODE_TYPES.has(nodeType)) {
    return !restriction?.leaves || restriction.leaves.includes(nodeType);
  }
  if (nodeType === "table") {
    if (restriction?.allowTables === false) return false;
    if (
      restriction?.containers &&
      (!restriction.containers.includes("table") ||
        !restriction.containers.includes("tableRow") ||
        !restriction.containers.includes("tableCell"))
    ) {
      return false;
    }
    return true;
  }
  if (restriction?.containers) {
    if (!restriction.containers.includes(nodeType)) return false;
    if (
      (nodeType === "bulletList" || nodeType === "orderedList") &&
      !restriction.containers.includes("listItem")
    ) {
      return false;
    }
    if (
      nodeType === "taskList" &&
      !restriction.containers.includes("taskItem")
    ) {
      return false;
    }
    if (nodeType === "steps" && !restriction.containers.includes("step")) {
      return false;
    }
    if (nodeType === "tabs" && !restriction.containers.includes("tab")) {
      return false;
    }
    if (nodeType === "columns" && !restriction.containers.includes("column")) {
      return false;
    }
  }
  return true;
}

interface InsertSlotInfo {
  parentType: string;
  parentId: string | null;
  parentPos: number | null;
  parentDepth: number;
  index: number;
}

function isStructureDecisionAllowed(
  decision: boolean | { allowed: false; reason?: string; code?: string },
): boolean {
  return (
    decision !== false &&
    !(
      typeof decision === "object" &&
      decision !== null &&
      decision.allowed === false
    )
  );
}

function isChildAllowedByParent(
  parentType: string,
  childType: string,
  restriction?: EditorBlockRestriction,
): boolean {
  if (childType === "section" && parentType !== "doc") return false;
  const allowMap = restriction?.allowedChildTypesByParent;
  if (!allowMap || !Object.hasOwn(allowMap, parentType)) return true;
  const allowed = allowMap[parentType];
  return allowed.includes(childType);
}

function resolveInsertSlotAt(
  doc: ProseMirrorNode,
  pos: number,
): InsertSlotInfo {
  const size = doc.content.size;
  const clamped = Number.isFinite(pos) ? Math.max(0, Math.min(pos, size)) : 0;
  const $pos = doc.resolve(clamped);
  const parentDepth =
    $pos.depth > 0 && $pos.parent.isTextblock ? $pos.depth - 1 : $pos.depth;
  if (parentDepth === 0) {
    return {
      parentType: "doc",
      parentId: null,
      parentPos: null,
      parentDepth: 0,
      index: $pos.index(0),
    };
  }
  const parentNode = $pos.node(parentDepth);
  return {
    parentType: parentNode.type.name,
    parentId:
      typeof parentNode.attrs?.id === "string" ? parentNode.attrs.id : null,
    parentPos: $pos.before(parentDepth),
    parentDepth,
    index: $pos.index(parentDepth),
  };
}

function blockContextForSlot(
  ctx: NestingContext,
  slot: InsertSlotInfo,
): NestingContext {
  return ctx.ancestors.length === slot.parentDepth
    ? ctx
    : { ...ctx, ancestors: ctx.ancestors.slice(0, slot.parentDepth) };
}

/** 检查单个 JSON/ProseMirror 节点树在给定上下文 `ctx` 中是否合法（R1/R2/R3）。 */
export function canJsonTreeFitContext(
  node: JSONContent,
  ctx: NestingContext,
  restriction?: EditorBlockRestriction,
  schema?: Schema,
): boolean {
  const type = node.type ?? "";
  if (!type) return false;
  if (type === "text" || type === "hardBreak" || type === "mention") {
    return true;
  }
  if (type === "inlineMath") {
    return !schema || Boolean(schema.nodes.inlineMath);
  }
  const parentType = ctx.ancestors.at(-1) ?? "doc";
  if (
    type !== "doc" &&
    !isChildAllowedByParent(parentType, type, restriction)
  ) {
    return false;
  }
  if (
    type !== "doc" &&
    type !== "listItem" &&
    type !== "taskItem" &&
    type !== "tableRow" &&
    type !== "tableCell" &&
    type !== "tableHeader" &&
    type !== "step" &&
    type !== "tab" &&
    type !== "column" &&
    !isKindAllowedByRestriction(type, restriction, schema)
  ) {
    return false;
  }
  if (type === "table" && ctx.inTable) return false;
  if (type === "tabs" && ctx.inTabs) return false;
  if (type === "columns" && (ctx.inColumns || ctx.inTable)) return false;
  const nextDepth = STRUCTURAL_CONTAINERS.has(type)
    ? ctx.structuralDepth + 1
    : ctx.structuralDepth;
  if (
    STRUCTURAL_CONTAINERS.has(type) &&
    nextDepth > MAX_STRUCTURAL_NESTING_DEPTH
  ) {
    return false;
  }
  if (!Array.isArray(node.content)) return true;
  const childCtx: NestingContext = {
    inTable: ctx.inTable || type === "table",
    inTabs: ctx.inTabs || type === "tabs",
    inColumns: ctx.inColumns || type === "columns",
    structuralDepth: nextDepth,
    ancestors: [...ctx.ancestors, type],
  };
  return node.content.every((child) =>
    canJsonTreeFitContext(child, childCtx, restriction, schema),
  );
}

/** 检查 ProseMirror 节点子树在给定 `NestingContext` 中是否完全合法。 */
export function canPmNodeFitContext(
  node: ProseMirrorNode,
  ctx: NestingContext,
): boolean {
  const type = node.type.name;
  const parentType = ctx.ancestors.at(-1) ?? "doc";
  if (type === "section" && parentType !== "doc") return false;
  if (type === "table" && ctx.inTable) return false;
  if (type === "tabs" && ctx.inTabs) return false;
  if (type === "columns" && (ctx.inColumns || ctx.inTable)) return false;
  const nextDepth = STRUCTURAL_CONTAINERS.has(type)
    ? ctx.structuralDepth + 1
    : ctx.structuralDepth;
  if (
    STRUCTURAL_CONTAINERS.has(type) &&
    nextDepth > MAX_STRUCTURAL_NESTING_DEPTH
  ) {
    return false;
  }
  if (node.childCount === 0) return true;
  const childCtx: NestingContext = {
    inTable: ctx.inTable || type === "table",
    inTabs: ctx.inTabs || type === "tabs",
    inColumns: ctx.inColumns || type === "columns",
    structuralDepth: nextDepth,
    ancestors: [...ctx.ancestors, type],
  };
  for (let i = 0; i < node.childCount; i += 1) {
    if (!canPmNodeFitContext(node.child(i), childCtx)) return false;
  }
  return true;
}

/**
 * 统一判定给定位置 `pos` 是否允许插入目标块 `kind`
 * （同时叠加宿主 `restriction`、`allowedChildTypesByParent`、`KdocStructureConstraint` 与 R1/R2/R3 嵌套规则）。
 */
export function canInsertBlockKindAt(
  state: EditorState,
  pos: number,
  kind: string,
  restriction?: EditorBlockRestriction,
  structureConstraint?: KdocStructureConstraint,
  options?: { source?: KdocStructureInsertContext["source"] },
): boolean {
  if (!isKindAllowedByRestriction(kind, restriction, state.schema)) {
    return false;
  }
  if (kind === "ai" || kind === "inlineMath") {
    return true;
  }
  const nodeType = kindToNodeType(kind);
  const slot = resolveInsertSlotAt(state.doc, pos);
  // section 仅允许平铺于文档顶层，不得嵌套进其他容器或另一 section。
  if (nodeType === "section" && slot.parentType !== "doc") {
    return false;
  }
  if (!isChildAllowedByParent(slot.parentType, nodeType, restriction)) {
    return false;
  }
  const ctx = resolveNestingContext(state.doc, pos);
  if (nodeType === "table" && ctx.inTable) return false;
  if (nodeType === "tabs" && ctx.inTabs) return false;
  if (nodeType === "columns" && (ctx.inColumns || ctx.inTable)) return false;
  if (
    STRUCTURAL_CONTAINERS.has(nodeType) &&
    ctx.structuralDepth + 1 > MAX_STRUCTURAL_NESTING_DEPTH
  ) {
    return false;
  }
  if (structureConstraint?.canInsertAt) {
    const decision = structureConstraint.canInsertAt({
      doc: state.doc,
      parentType: slot.parentType,
      parentId: slot.parentId,
      parentPos: slot.parentPos,
      index: slot.index,
      candidateType: nodeType,
      source: options?.source ?? "command",
    });
    if (!isStructureDecisionAllowed(decision)) return false;
  }
  return true;
}

/** 检查一组 ProseMirror 节点是否可合法放入目标文档位置 `pos`。 */
export function canInsertNodesAt(
  state: EditorState,
  pos: number,
  nodes: readonly ProseMirrorNode[] | Fragment,
  restriction?: EditorBlockRestriction,
  structureConstraint?: KdocStructureConstraint,
  options?: { source?: KdocStructureInsertContext["source"] },
): boolean {
  const ctx = resolveNestingContext(state.doc, pos);
  const slot = resolveInsertSlotAt(state.doc, pos);
  const blockCtx = blockContextForSlot(ctx, slot);
  const list: ProseMirrorNode[] = [];
  if (nodes instanceof Fragment) {
    nodes.forEach((n) => list.push(n));
  } else {
    list.push(...nodes);
  }
  let blockOffset = 0;
  return list.every((node) => {
    if (!canPmNodeFitContext(node, blockCtx)) return false;
    if (restriction) {
      if (
        !canJsonTreeFitContext(
          node.toJSON() as JSONContent,
          blockCtx,
          restriction,
          state.schema,
        )
      ) {
        return false;
      }
    }
    if (structureConstraint?.canInsertAt && !node.isInline) {
      const decision = structureConstraint.canInsertAt({
        doc: state.doc,
        parentType: slot.parentType,
        parentId: slot.parentId,
        parentPos: slot.parentPos,
        index: slot.index + blockOffset,
        candidateType: node.type.name,
        candidateNode: node,
        source: options?.source ?? "transform",
      });
      blockOffset += 1;
      if (!isStructureDecisionAllowed(decision)) return false;
    }
    return true;
  });
}

/** 检查位置 `pos` 处的块是否允许转换为目标类型 `target`。 */
export function canConvertBlockAt(
  state: EditorState,
  pos: number,
  target: BlockConvertTarget,
  restriction?: EditorBlockRestriction,
  structureConstraint?: KdocStructureConstraint,
): boolean {
  const node = safeNodeAt(state.doc, pos);
  if (!node || !isConvertibleBlock(node.type.name)) return false;

  const targetType = target.startsWith("heading-") ? "heading" : target;
  if (!isKindAllowedByRestriction(targetType, restriction, state.schema)) {
    return false;
  }

  const slot = resolveInsertSlotAt(state.doc, pos);
  if (!isChildAllowedByParent(slot.parentType, targetType, restriction)) {
    return false;
  }

  if (structureConstraint?.canConvertBlock) {
    const decision = structureConstraint.canConvertBlock({
      doc: state.doc,
      pos,
      node,
      targetType,
    });
    if (!isStructureDecisionAllowed(decision)) return false;
  }

  const ctx = resolveNestingContext(state.doc, pos);
  try {
    const replacements = convertBlock(node.toJSON() as JSONContent, target);
    if (replacements.length === 0) return false;
    return replacements.every((item) => {
      if (!canJsonTreeFitContext(item, ctx, restriction, state.schema)) {
        return false;
      }
      state.schema.nodeFromJSON(item);
      return true;
    });
  } catch {
    return false;
  }
}

const FLATTENED_CONTAINER_TYPES = new Set([
  "section",
  "columns",
  "column",
  "details",
  "tabs",
  "tab",
  "callout",
  "steps",
  "step",
  "blockquote",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
]);

function boldParagraph(
  text: string,
  schema: Schema,
  allocateId: () => string,
): JSONContent | null {
  const trimmed = text.trim();
  if (!trimmed || !schema.nodes.paragraph) return null;
  return {
    type: "paragraph",
    attrs: { id: allocateId() },
    content: [
      {
        type: "text",
        text: trimmed,
        ...(schema.marks.bold ? { marks: [{ type: "bold" }] } : {}),
      },
    ],
  };
}

function emptyParagraphJson(
  schema: Schema,
  allocateId: () => string,
): JSONContent | null {
  if (!schema.nodes.paragraph) return null;
  return {
    type: "paragraph",
    attrs: { id: allocateId() },
  };
}

function flattenDisallowedContainer(
  node: JSONContent,
  ctx: NestingContext,
  schema: Schema,
  allocateId: () => string,
  flattenedKinds: Set<string>,
  restriction?: EditorBlockRestriction,
  constraintCtx?: SanitizeConstraintContext,
): JSONContent[] {
  const type = node.type ?? "";
  if (type) flattenedKinds.add(type);
  const out: JSONContent[] = [];

  if (type === "details") {
    const summary =
      typeof node.attrs?.summary === "string" ? node.attrs.summary : "";
    const headingPara = boldParagraph(summary, schema, allocateId);
    if (headingPara) out.push(headingPara);
  } else if (type === "tab") {
    const label = typeof node.attrs?.label === "string" ? node.attrs.label : "";
    const labelPara = boldParagraph(label, schema, allocateId);
    if (labelPara) out.push(labelPara);
  }

  const children = Array.isArray(node.content) ? node.content : [];
  for (const child of children) {
    out.push(
      ...sanitizeSingleJsonNode(
        child,
        ctx,
        schema,
        allocateId,
        flattenedKinds,
        restriction,
        constraintCtx,
      ),
    );
  }
  return out;
}

interface SanitizeConstraintContext {
  doc: ProseMirrorNode;
  constraint?: KdocStructureConstraint;
  parentId: string | null;
  parentPos: number | null;
  nextIndex: number;
  source: KdocStructureInsertContext["source"];
}

function sanitizeSingleJsonNode(
  node: JSONContent,
  ctx: NestingContext,
  schema: Schema,
  allocateId: () => string,
  flattenedKinds: Set<string>,
  restriction?: EditorBlockRestriction,
  constraintCtx?: SanitizeConstraintContext,
): JSONContent[] {
  const type = node.type ?? "";
  if (!type) return [];
  if (
    type === "text" ||
    type === "hardBreak" ||
    type === "mention" ||
    type === "inlineMath"
  ) {
    return [node];
  }

  const parentType = ctx.ancestors.at(-1) ?? "doc";
  const nodeType = schema.nodes[type];
  const violatesTable = type === "table" && ctx.inTable;
  const violatesTabs = type === "tabs" && ctx.inTabs;
  const violatesColumns = type === "columns" && (ctx.inColumns || ctx.inTable);
  const violatesParentAllowList = !isChildAllowedByParent(
    parentType,
    type,
    restriction,
  );
  const nextDepth = STRUCTURAL_CONTAINERS.has(type)
    ? ctx.structuralDepth + 1
    : ctx.structuralDepth;
  const violatesDepth =
    STRUCTURAL_CONTAINERS.has(type) && nextDepth > MAX_STRUCTURAL_NESTING_DEPTH;

  // 孤立表行/单元格/tab/step/column 碎片在无法整体放置时一律降级展平内部合法子块
  const isOrphanStructuralSubNode =
    (type === "tableRow" && parentType !== "table") ||
    ((type === "tableCell" || type === "tableHeader") &&
      parentType !== "tableRow") ||
    (type === "tab" && parentType !== "tabs") ||
    (type === "step" && parentType !== "steps") ||
    (type === "column" && parentType !== "columns");

  const violatesConstraint =
    constraintCtx?.constraint?.canInsertAt !== undefined &&
    !isStructureDecisionAllowed(
      constraintCtx.constraint.canInsertAt({
        doc: constraintCtx.doc,
        parentType,
        parentId: constraintCtx.parentId,
        parentPos: constraintCtx.parentPos,
        index: constraintCtx.nextIndex,
        candidateType: type,
        candidateNode: node,
        source: constraintCtx.source,
      }),
    );

  if (
    !nodeType ||
    violatesTable ||
    violatesTabs ||
    violatesColumns ||
    violatesParentAllowList ||
    violatesDepth ||
    isOrphanStructuralSubNode ||
    violatesConstraint
  ) {
    if (FLATTENED_CONTAINER_TYPES.has(type)) {
      return flattenDisallowedContainer(
        node,
        ctx,
        schema,
        allocateId,
        flattenedKinds,
        restriction,
        constraintCtx,
      );
    }
    if (type) flattenedKinds.add(type);
    return [];
  }

  if (!Array.isArray(node.content)) {
    if (constraintCtx) constraintCtx.nextIndex += 1;
    return [node];
  }

  const childCtx: NestingContext = {
    inTable: ctx.inTable || type === "table",
    inTabs: ctx.inTabs || type === "tabs",
    inColumns: ctx.inColumns || type === "columns",
    structuralDepth: nextDepth,
    ancestors: [...ctx.ancestors, type],
  };

  const childConstraintCtx: SanitizeConstraintContext | undefined =
    constraintCtx
      ? {
          doc: constraintCtx.doc,
          constraint: constraintCtx.constraint,
          parentId: typeof node.attrs?.id === "string" ? node.attrs.id : null,
          parentPos: null,
          nextIndex: 0,
          source: constraintCtx.source,
        }
      : undefined;

  const sanitizedChildren: JSONContent[] = [];
  for (const child of node.content) {
    sanitizedChildren.push(
      ...sanitizeSingleJsonNode(
        child,
        childCtx,
        schema,
        allocateId,
        flattenedKinds,
        restriction,
        childConstraintCtx,
      ),
    );
  }

  if (sanitizedChildren.length === 0) {
    if (NON_EMPTY_CONTAINER_PARENTS.has(type) && type !== "doc") {
      const fallback = emptyParagraphJson(schema, allocateId);
      if (fallback) sanitizedChildren.push(fallback);
      else return [];
    } else if (
      type === "columns" ||
      type === "table" ||
      type === "tableRow" ||
      type === "tabs" ||
      type === "steps" ||
      type === "bulletList" ||
      type === "orderedList" ||
      type === "taskList"
    ) {
      return [];
    }
  }

  if (type === "columns") {
    const columnsOnly = sanitizedChildren.filter(
      (child) => child.type === "column",
    );
    if (columnsOnly.length < 2) {
      flattenedKinds.add("columns");
      return columnsOnly.flatMap((col) =>
        Array.isArray(col.content) ? col.content : [],
      );
    }
    if (constraintCtx) constraintCtx.nextIndex += 1;
    return [{ ...node, content: columnsOnly.slice(0, 6) }];
  }

  if (constraintCtx) constraintCtx.nextIndex += 1;
  return [{ ...node, content: sanitizedChildren }];
}

/** 对 `JSONContent[]` 依据目标 `NestingContext` 执行确定性嵌套净化（非法嵌套自动展平）。 */
export function sanitizeJsonNodesForContext(
  nodes: readonly JSONContent[],
  ctx: NestingContext,
  schema: Schema,
  allocateId: () => string = newBlockId,
  restriction?: EditorBlockRestriction,
  constraintCtx?: SanitizeConstraintContext,
): { nodes: JSONContent[]; flattenedKinds: string[] } {
  const flattenedKinds = new Set<string>();
  const out: JSONContent[] = [];
  for (const node of nodes) {
    out.push(
      ...sanitizeSingleJsonNode(
        node,
        ctx,
        schema,
        allocateId,
        flattenedKinds,
        restriction,
        constraintCtx,
      ),
    );
  }
  return {
    nodes: out,
    flattenedKinds: [...flattenedKinds],
  };
}

function sliceHasViolation(
  fragment: Fragment,
  ctx: NestingContext,
  schema?: Schema,
  restriction?: EditorBlockRestriction,
  constraintCtx?: SanitizeConstraintContext,
): boolean {
  let blockOffset = 0;
  for (let i = 0; i < fragment.childCount; i += 1) {
    const child = fragment.child(i);
    if (!canPmNodeFitContext(child, ctx)) return true;
    if (
      restriction?.allowedChildTypesByParent &&
      !canJsonTreeFitContext(
        child.toJSON() as JSONContent,
        ctx,
        { allowedChildTypesByParent: restriction.allowedChildTypesByParent },
        schema,
      )
    ) {
      return true;
    }
    if (constraintCtx?.constraint?.canInsertAt && !child.isInline) {
      const decision = constraintCtx.constraint.canInsertAt({
        doc: constraintCtx.doc,
        parentType: ctx.ancestors.at(-1) ?? "doc",
        parentId: constraintCtx.parentId,
        parentPos: constraintCtx.parentPos,
        index: constraintCtx.nextIndex + blockOffset,
        candidateType: child.type.name,
        candidateNode: child,
        source: constraintCtx.source,
      });
      blockOffset += 1;
      if (!isStructureDecisionAllowed(decision)) return true;
    }
    // 同时检查来自表格选区切片的 tableRow / tableCell 在不可用上下文下的冲突
    const name = child.type.name;
    if (
      (name === "tableRow" || name === "tableCell" || name === "tableHeader") &&
      ctx.inTable
    ) {
      // 若在单元格内直接替换进整行/整格，会造成结构冲突或外溢
      return true;
    }
  }
  return false;
}

/**
 * 对即将插入 `state` 指定位置 `pos` 的 `Slice` 执行嵌套与通用结构合法性净化。
 * 若不存在任何违规，原样返回 `slice` 以保留 ProseMirror 的 `openStart`/`openEnd` 文本拼接体验；
 * 若存在 `table`-in-`table` / `tabs`-in-`tabs` / 深度 > 3 / 嵌套 `section` / 白名单或结构约束违规，
 * 则确定性展平违规容器或丢弃非法节点并重建安全 `Slice`。
 */
export function sanitizeSliceForPos(
  slice: Slice,
  state: EditorState,
  pos: number,
  allocateId: () => string = newBlockId,
  restriction?: EditorBlockRestriction,
  structureConstraint?: KdocStructureConstraint,
  options?: { source?: KdocStructureInsertContext["source"] },
): { slice: Slice; modified: boolean; flattenedKinds: string[] } {
  const ctx = resolveNestingContext(state.doc, pos);
  const slot = resolveInsertSlotAt(state.doc, pos);
  const blockCtx = blockContextForSlot(ctx, slot);
  const checkConstraintCtx: SanitizeConstraintContext | undefined =
    structureConstraint?.canInsertAt
      ? {
          doc: state.doc,
          constraint: structureConstraint,
          parentId: slot.parentId,
          parentPos: slot.parentPos,
          nextIndex: slot.index,
          source: options?.source ?? "paste",
        }
      : undefined;
  if (
    !sliceHasViolation(
      slice.content,
      blockCtx,
      state.schema,
      restriction,
      checkConstraintCtx,
    )
  ) {
    return { slice, modified: false, flattenedKinds: [] };
  }

  const rawJson: JSONContent[] = [];
  slice.content.forEach((child) => {
    rawJson.push(child.toJSON() as JSONContent);
  });

  const { nodes: sanitizedJson, flattenedKinds } = sanitizeJsonNodesForContext(
    rawJson,
    blockCtx,
    state.schema,
    allocateId,
    restriction,
    checkConstraintCtx ? { ...checkConstraintCtx } : undefined,
  );

  const pmNodes: ProseMirrorNode[] = [];
  for (const item of sanitizedJson) {
    try {
      pmNodes.push(state.schema.nodeFromJSON(item));
    } catch {
      // 跳过单个无法按当前受限 schema 构造的碎片节点
    }
  }

  if (pmNodes.length === 0) {
    return {
      slice: Slice.empty,
      modified: true,
      flattenedKinds,
    };
  }

  const isAllInline = pmNodes.every((n) => n.isInline);
  if (isAllInline) {
    return {
      slice: new Slice(Fragment.from(pmNodes), 0, 0),
      modified: true,
      flattenedKinds,
    };
  }

  // 当原始 slice 仅包着纯块集合或存在非法的开合表格边时，降级为块级边界替换
  return {
    slice: new Slice(Fragment.from(pmNodes), 0, 0),
    modified: true,
    flattenedKinds,
  };
}

/**
 * 针对 `prosemirror-tables` 表格粘贴路径（`tableEditing().props.handlePaste`）的
 * 嵌套净化：保留外层表格行/格网格结构（允许跨格粘贴普通表格），但对每个待写入
 * 单元格内部的子内容按当前表格位置上下文（`inTable = true`）执行嵌套合法性净化，
 * 自动展平单元格内的嵌套 `table`、禁止在 `tabs` 内嵌套 `tabs` 及阻断超深容器；
 * 若切片本身并非表格结构（例如多格选区粘贴普通块），直接退化走 `sanitizeSliceForPos`。
 */
export function sanitizeTablePasteSlice(
  slice: Slice,
  state: EditorState,
  allocateId: () => string = newBlockId,
): Slice {
  if (slice.size === 0) return slice;
  const ctx = resolveNestingContext(state.doc, state.selection.from);
  const cellCtx: NestingContext = {
    ...ctx,
    inTable: true,
    ancestors:
      ctx.ancestors.includes("tableCell") ||
      ctx.ancestors.includes("tableHeader")
        ? ctx.ancestors
        : [...ctx.ancestors, "tableCell"],
  };

  let modified = false;

  const sanitizeCellNode = (cellNode: ProseMirrorNode): ProseMirrorNode => {
    if (!sliceHasViolation(cellNode.content, cellCtx)) {
      return cellNode;
    }
    const rawJson: JSONContent[] = [];
    cellNode.content.forEach((child) => {
      rawJson.push(child.toJSON() as JSONContent);
    });
    const { nodes: sanitizedJson } = sanitizeJsonNodesForContext(
      rawJson,
      cellCtx,
      state.schema,
      allocateId,
    );
    const pmNodes: ProseMirrorNode[] = [];
    for (const item of sanitizedJson) {
      try {
        pmNodes.push(state.schema.nodeFromJSON(item));
      } catch {
        // 跳过当前 schema 不接受的碎片节点
      }
    }
    if (pmNodes.length === 0) {
      const fallback = state.schema.nodes.paragraph?.create({
        id: allocateId(),
      });
      if (fallback) pmNodes.push(fallback);
    }
    modified = true;
    return cellNode.type.create(cellNode.attrs, Fragment.from(pmNodes));
  };

  const sanitizeTableGridNode = (node: ProseMirrorNode): ProseMirrorNode => {
    const role = node.type.spec.tableRole;
    if (role === "cell" || role === "header_cell") {
      return sanitizeCellNode(node);
    }
    if (role === "table" || role === "row") {
      const children: ProseMirrorNode[] = [];
      for (let i = 0; i < node.childCount; i += 1) {
        children.push(sanitizeTableGridNode(node.child(i)));
      }
      return modified
        ? node.type.create(node.attrs, Fragment.from(children))
        : node;
    }
    return node;
  };

  const firstChild =
    slice.content.childCount > 0 ? slice.content.child(0) : null;
  const firstRole = firstChild?.type.spec.tableRole;
  if (
    firstRole === "table" ||
    firstRole === "row" ||
    firstRole === "cell" ||
    firstRole === "header_cell"
  ) {
    const outChildren: ProseMirrorNode[] = [];
    for (let i = 0; i < slice.content.childCount; i += 1) {
      outChildren.push(sanitizeTableGridNode(slice.content.child(i)));
    }
    if (!modified) return slice;
    return new Slice(Fragment.from(outChildren), 0, 0);
  }

  return sanitizeSliceForPos(slice, state, state.selection.from, allocateId)
    .slice;
}
