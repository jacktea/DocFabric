// 复用内容（Snippet）展开与解除关联核心纯逻辑（P2-T096）。
// 支持将任意合法 KDoc 正文深拷贝、全量分配全新不冲突的 blockId、
// 重映射片段内部自引用 #blockId 锚点、按宿主 Schema 安全适配受限块并报告
// degradedKinds，以及规划单步可撤销的插入/解绑 ProseMirror 事务。

import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import {
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import { kdocBlockText } from "@docfabric/kdoc-diff/core";
import { newBlockId, toKdocInput } from "./extensions.ts";
import { insertRangeAt } from "./insertAnchor.ts";
import {
  MAX_STRUCTURAL_NESTING_DEPTH,
  resolveNestingContext,
  STRUCTURAL_CONTAINERS,
  type NestingContext,
} from "./nestingPolicy.ts";

const KDOC_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface SnippetCopyResult {
  inserted: boolean;
  degradedKinds: string[];
  error?: string;
}

export interface PrepareSnippetCopyOptions {
  /** 允许嵌套 snippetRef 时是否保留为单层引用节点（默认 true）。 */
  preserveNestedSnippetRef?: boolean;
  /** 目标插入位置的祖先嵌套上下文（用于叠加 R1/R2/R3 确定性展平防线）。 */
  targetContext?: NestingContext;
}

export interface SnippetCopyPrepared {
  ok: true;
  nodes: ProseMirrorNode[];
  degradedKinds: string[];
  idMap: Map<string, string>;
}

export interface SnippetCopyFailure {
  ok: false;
  error: string;
  degradedKinds: string[];
}

export type PrepareSnippetCopyResult = SnippetCopyPrepared | SnippetCopyFailure;

export interface SnippetSchemaCompatibility {
  valid: boolean;
  compatible: boolean;
  degradedKinds: string[];
  error?: string;
}

export interface PlannedSnippetTransaction {
  tr: Transaction | null;
  result: SnippetCopyResult;
}

/**
 * 收集文档内全部已占用的合法 KDoc blockId，可排除即将被原地替换的区间。
 */
export function collectUsedBlockIds(
  doc: ProseMirrorNode,
  excludeFrom = -1,
  excludeTo = -1,
): Set<string> {
  const used = new Set<string>();
  doc.descendants((node, pos) => {
    if (
      excludeFrom >= 0 &&
      excludeTo > excludeFrom &&
      pos >= excludeFrom &&
      pos < excludeTo
    ) {
      return false;
    }
    const id = node.attrs?.id;
    if (typeof id === "string" && KDOC_ID.test(id)) {
      used.add(id);
    }
    return true;
  });
  return used;
}

function allocateFreshBlockId(usedIds: Set<string>): string {
  let candidate = newBlockId();
  while (usedIds.has(candidate)) {
    candidate = newBlockId();
  }
  usedIds.add(candidate);
  return candidate;
}

function filterSupportedMarks(
  marks: JSONContent["marks"],
  schema: Schema,
): JSONContent["marks"] {
  if (!Array.isArray(marks) || marks.length === 0) return undefined;
  const supported = marks.filter(
    (mark) =>
      typeof mark?.type === "string" && Boolean(schema.marks[mark.type]),
  );
  return supported.length > 0 ? supported : undefined;
}

function describeUnsupportedLeaf(node: JSONContent): string | null {
  const typeName = node.type ?? "";
  const attrs = node.attrs ?? {};
  switch (typeName) {
    case "horizontalRule":
      return null;
    case "snippetRef": {
      const snippetId =
        typeof attrs.snippetId === "string" ? attrs.snippetId : "";
      const rev =
        typeof attrs.revision === "number" && Number.isInteger(attrs.revision)
          ? attrs.revision
          : null;
      if (snippetId && rev !== null) {
        return `[关联引用: ${snippetId} #${rev}]`;
      }
      return snippetId ? `[关联引用: ${snippetId}]` : "[关联引用]";
    }
    case "apiRef": {
      const apiId =
        typeof attrs.apiDefinitionId === "string" ? attrs.apiDefinitionId : "";
      const opId =
        typeof attrs.operationId === "string" ? attrs.operationId : "";
      if (apiId && opId) return `[API 引用: ${apiId} / ${opId}]`;
      return apiId ? `[API 引用: ${apiId}]` : "[API 引用]";
    }
    case "embed": {
      const provider = typeof attrs.provider === "string" ? attrs.provider : "";
      const resourceId =
        typeof attrs.resourceId === "string" ? attrs.resourceId : "";
      if (provider && resourceId)
        return `[外部嵌入: ${provider} (${resourceId})]`;
      return provider ? `[外部嵌入: ${provider}]` : "[外部嵌入]";
    }
    case "documentRef": {
      const docId =
        typeof attrs.documentId === "string" ? attrs.documentId : "";
      return docId ? `[文档引用: ${docId}]` : "[文档引用]";
    }
    case "mathBlock": {
      const latex = typeof attrs.latex === "string" ? attrs.latex.trim() : "";
      return latex ? `$$${latex}$$` : "[公式]";
    }
    case "mermaidBlock": {
      const code = typeof attrs.code === "string" ? attrs.code.trim() : "";
      return code ? `\`\`\`mermaid\n${code}\n\`\`\`` : "[Mermaid 图表]";
    }
    case "drawingBlock": {
      const title = typeof attrs.title === "string" ? attrs.title.trim() : "";
      const drawingId =
        typeof attrs.drawingId === "string" ? attrs.drawingId : "";
      return title || drawingId ? `[画板: ${title || drawingId}]` : "[画板]";
    }
    case "image": {
      const alt = typeof attrs.altText === "string" ? attrs.altText.trim() : "";
      const assetId = typeof attrs.assetId === "string" ? attrs.assetId : "";
      return alt || assetId ? `[图片: ${alt || assetId}]` : "[图片]";
    }
    case "attachment": {
      const assetId = typeof attrs.assetId === "string" ? attrs.assetId : "";
      return assetId ? `[附件: ${assetId}]` : "[附件]";
    }
    default: {
      const text = kdocBlockText(node).trim();
      return text || (typeName ? `[${typeName}]` : null);
    }
  }
}

function recordDegraded(degraded: Set<string>, typeName: string) {
  if (typeName) degraded.add(typeName);
}

function firstBlockIdOf(nodes: readonly JSONContent[]): string | null {
  for (const node of nodes) {
    const id = node.attrs?.id;
    if (typeof id === "string" && KDOC_ID.test(id)) return id;
  }
  return null;
}

function adaptNodeForSnippetCopy(
  node: JSONContent,
  schema: Schema,
  usedIds: Set<string>,
  idMap: Map<string, string>,
  degraded: Set<string>,
  options: PrepareSnippetCopyOptions,
  currentCtx: NestingContext,
): JSONContent[] {
  const typeName = node.type ?? "paragraph";

  if (typeName === "text") {
    const marks = filterSupportedMarks(node.marks, schema);
    return [
      {
        type: "text",
        text: node.text ?? "",
        ...(marks ? { marks } : {}),
      },
    ];
  }

  if (typeName === "hardBreak") {
    return schema.nodes.hardBreak ? [{ type: "hardBreak" }] : [];
  }

  if (typeName === "mention") {
    if (schema.nodes.mention) {
      return [
        {
          type: "mention",
          attrs: { ...(node.attrs ?? {}) },
        },
      ];
    }
    recordDegraded(degraded, "mention");
    const userId =
      typeof node.attrs?.userId === "string" ? node.attrs.userId.trim() : "";
    const marks = filterSupportedMarks(node.marks, schema);
    return [
      {
        type: "text",
        text: userId ? `@${userId}` : "@",
        ...(marks ? { marks } : {}),
      },
    ];
  }

  if (typeName === "inlineMath") {
    const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
    if (schema.nodes.inlineMath && latex) {
      return [
        {
          type: "inlineMath",
          attrs: { latex },
        },
      ];
    }
    recordDegraded(degraded, "inlineMath");
    const marks = filterSupportedMarks(node.marks, schema);
    return latex
      ? [
          {
            type: "text",
            text: `$${latex}$`,
            ...(marks ? { marks } : {}),
          },
        ]
      : [];
  }

  const oldId =
    typeof node.attrs?.id === "string" && KDOC_ID.test(node.attrs.id)
      ? node.attrs.id
      : null;
  const nodeType = schema.nodes[typeName];

  const isDisallowedSnippetRef =
    typeName === "snippetRef" && options.preserveNestedSnippetRef === false;
  const nextDepth = STRUCTURAL_CONTAINERS.has(typeName)
    ? currentCtx.structuralDepth + 1
    : currentCtx.structuralDepth;
  const violatesNesting =
    (typeName === "table" && currentCtx.inTable) ||
    (typeName === "tabs" && currentCtx.inTabs) ||
    (typeName === "columns" && (currentCtx.inColumns || currentCtx.inTable)) ||
    (STRUCTURAL_CONTAINERS.has(typeName) &&
      nextDepth > MAX_STRUCTURAL_NESTING_DEPTH);

  if (!nodeType || isDisallowedSnippetRef || violatesNesting) {
    recordDegraded(degraded, typeName);
    const paraType = schema.nodes.paragraph;
    if (!paraType) return [];

    // 容器块受限降级：保留标题/摘要语义并递归适配子块
    if (typeName === "details") {
      const emitted: JSONContent[] = [];
      const summary =
        typeof node.attrs?.summary === "string"
          ? node.attrs.summary.trim()
          : "";
      if (summary) {
        const summaryId = allocateFreshBlockId(usedIds);
        emitted.push({
          type: "paragraph",
          attrs: { id: summaryId },
          content: [
            {
              type: "text",
              text: summary,
              ...(schema.marks.bold ? { marks: [{ type: "bold" }] } : {}),
            },
          ],
        });
      }
      const children = (node.content ?? []).flatMap((child) =>
        adaptNodeForSnippetCopy(
          child,
          schema,
          usedIds,
          idMap,
          degraded,
          options,
          currentCtx,
        ),
      );
      emitted.push(...children);
      const firstId = firstBlockIdOf(emitted);
      if (oldId && firstId && !idMap.has(oldId)) {
        idMap.set(oldId, firstId);
      }
      return emitted;
    }

    if (
      typeName === "columns" ||
      typeName === "column" ||
      typeName === "tabs" ||
      typeName === "tab" ||
      typeName === "steps" ||
      typeName === "step" ||
      typeName === "callout" ||
      typeName === "blockquote" ||
      typeName === "bulletList" ||
      typeName === "orderedList" ||
      typeName === "taskList" ||
      typeName === "listItem" ||
      typeName === "taskItem" ||
      typeName === "table" ||
      typeName === "tableRow" ||
      typeName === "tableCell" ||
      typeName === "tableHeader"
    ) {
      const emitted: JSONContent[] = [];
      const emitChildren = (children: readonly JSONContent[]) => {
        for (const child of children) {
          const childType = child.type ?? "";
          if (typeName === "table" && childType === "tableRow") {
            for (const cell of child.content ?? []) {
              emitChildren(cell.content ?? []);
            }
          } else if (typeName === "columns" && childType === "column") {
            emitChildren(child.content ?? []);
          } else if (typeName === "tabs" && childType === "tab") {
            const label =
              typeof child.attrs?.label === "string"
                ? child.attrs.label.trim()
                : "";
            if (label) {
              emitted.push({
                type: "paragraph",
                attrs: { id: allocateFreshBlockId(usedIds) },
                content: [
                  {
                    type: "text",
                    text: label,
                    ...(schema.marks.bold ? { marks: [{ type: "bold" }] } : {}),
                  },
                ],
              });
            }
            emitChildren(child.content ?? []);
          } else if (typeName === "steps" && childType === "step") {
            emitChildren(child.content ?? []);
          } else if (
            (typeName === "bulletList" ||
              typeName === "orderedList" ||
              typeName === "taskList") &&
            (childType === "listItem" || childType === "taskItem")
          ) {
            emitChildren(child.content ?? []);
          } else {
            emitted.push(
              ...adaptNodeForSnippetCopy(
                child,
                schema,
                usedIds,
                idMap,
                degraded,
                options,
                currentCtx,
              ),
            );
          }
        }
      };

      if (typeName === "tab") {
        const label =
          typeof node.attrs?.label === "string" ? node.attrs.label.trim() : "";
        if (label) {
          emitted.push({
            type: "paragraph",
            attrs: { id: allocateFreshBlockId(usedIds) },
            content: [
              {
                type: "text",
                text: label,
                ...(schema.marks.bold ? { marks: [{ type: "bold" }] } : {}),
              },
            ],
          });
        }
      }
      emitChildren(node.content ?? []);
      const firstId = firstBlockIdOf(emitted);
      if (oldId && firstId && !idMap.has(oldId)) {
        idMap.set(oldId, firstId);
      }
      return emitted;
    }

    const fallbackText = describeUnsupportedLeaf(node);
    if (!fallbackText) return [];
    const newId = allocateFreshBlockId(usedIds);
    if (oldId && !idMap.has(oldId)) {
      idMap.set(oldId, newId);
    }
    return [
      {
        type: "paragraph",
        attrs: { id: newId },
        content: [{ type: "text", text: fallbackText }],
      },
    ];
  }

  const nextAttrs: Record<string, unknown> = { ...(node.attrs ?? {}) };
  if (nodeType.isBlock) {
    const newId = allocateFreshBlockId(usedIds);
    nextAttrs.id = newId;
    if (oldId && !idMap.has(oldId)) {
      idMap.set(oldId, newId);
    }
  }

  const childCtx: NestingContext = {
    inTable: currentCtx.inTable || typeName === "table",
    inTabs: currentCtx.inTabs || typeName === "tabs",
    inColumns: currentCtx.inColumns || typeName === "columns",
    structuralDepth: nextDepth,
    ancestors: [...currentCtx.ancestors, typeName],
  };

  const adaptedChildren = node.content
    ? node.content.flatMap((child) =>
        adaptNodeForSnippetCopy(
          child,
          schema,
          usedIds,
          idMap,
          degraded,
          options,
          childCtx,
        ),
      )
    : undefined;

  if (
    Array.isArray(node.content) &&
    node.content.length > 0 &&
    adaptedChildren &&
    adaptedChildren.length === 0 &&
    !nodeType.isTextblock &&
    !nodeType.isAtom
  ) {
    return [];
  }

  return [
    {
      ...node,
      attrs: Object.keys(nextAttrs).length > 0 ? nextAttrs : undefined,
      ...(adaptedChildren !== undefined ? { content: adaptedChildren } : {}),
    },
  ];
}

function remapInternalAnchorHref(
  href: string,
  idMap: ReadonlyMap<string, string>,
): string {
  if (!href.startsWith("#")) return href;
  const rawId = href.slice(1);
  if (!rawId) return href;
  const direct = idMap.get(rawId);
  if (direct) return `#${direct}`;
  try {
    const decoded = decodeURIComponent(rawId);
    const mapped = idMap.get(decoded);
    if (mapped) return `#${mapped}`;
  } catch {
    // 保持无效百分比编码原样
  }
  return href;
}

function remapLinkAnchors(
  nodes: readonly JSONContent[],
  idMap: ReadonlyMap<string, string>,
): JSONContent[] {
  if (idMap.size === 0) return [...nodes];
  return nodes.map((node) => {
    const nextMarks = Array.isArray(node.marks)
      ? node.marks.map((mark) => {
          if (
            mark.type === "link" &&
            typeof mark.attrs?.href === "string" &&
            mark.attrs.href.startsWith("#")
          ) {
            const nextHref = remapInternalAnchorHref(mark.attrs.href, idMap);
            if (nextHref !== mark.attrs.href) {
              return {
                ...mark,
                attrs: { ...mark.attrs, href: nextHref },
              };
            }
          }
          return mark;
        })
      : undefined;
    const nextContent = Array.isArray(node.content)
      ? remapLinkAnchors(node.content, idMap)
      : undefined;
    return {
      ...node,
      ...(nextMarks !== undefined ? { marks: nextMarks } : {}),
      ...(nextContent !== undefined ? { content: nextContent } : {}),
    };
  });
}

function isAllEmptyParagraphs(nodes: readonly ProseMirrorNode[]): boolean {
  return (
    nodes.length > 0 &&
    nodes.every(
      (node) => node.type.name === "paragraph" && node.content.size === 0,
    )
  );
}

/**
 * 将合法 KDoc 片段深拷贝、全量重映射不冲突块 ID 与文内 `#blockId` 自引用锚点，
 * 并按宿主 Schema 适配受限块与输出结构化降级报告。非法/空内容 fail-closed。
 */
export function prepareSnippetCopyNodes(
  schema: Schema,
  kdocBody: unknown,
  usedIds: ReadonlySet<string>,
  options: PrepareSnippetCopyOptions = {},
): PrepareSnippetCopyResult {
  const converted = kdocToTiptap(kdocBody);
  if (!converted.ok) {
    return {
      ok: false,
      error: converted.issues[0]?.message ?? "复用内容格式无效，无法展开",
      degradedKinds: [],
    };
  }
  const rawNodes = converted.value.content as JSONContent[];
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
    return {
      ok: false,
      error: "复用内容为空，无法展开",
      degradedKinds: [],
    };
  }

  const allocatedIds = new Set(usedIds);
  const idMap = new Map<string, string>();
  const degraded = new Set<string>();

  const rootCtx: NestingContext = options.targetContext ?? {
    inTable: false,
    inTabs: false,
    inColumns: false,
    structuralDepth: 0,
    ancestors: [],
  };
  const adapted = rawNodes.flatMap((node) =>
    adaptNodeForSnippetCopy(
      node,
      schema,
      allocatedIds,
      idMap,
      degraded,
      options,
      rootCtx,
    ),
  );
  const degradedKinds = [...degraded];

  if (adapted.length === 0) {
    return {
      ok: false,
      error: "复用内容在当前编辑器模式下没有可插入的有效块",
      degradedKinds,
    };
  }

  const remapped = remapLinkAnchors(adapted, idMap);

  let pmNodes: ProseMirrorNode[];
  try {
    pmNodes = remapped.map((item) => schema.nodeFromJSON(item));
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error && err.message
          ? `展开后的内容不符合当前编辑器 Schema: ${err.message}`
          : "展开后的内容不符合当前编辑器 Schema",
      degradedKinds,
    };
  }

  if (pmNodes.length === 0 || isAllEmptyParagraphs(pmNodes)) {
    return {
      ok: false,
      error: "复用内容为空，无法展开",
      degradedKinds,
    };
  }

  const serialized = toKdocInput({
    type: "doc",
    content: pmNodes.map((node) => node.toJSON() as JSONContent),
  });
  const roundTrip = tiptapToKdoc(serialized);
  if (!roundTrip.ok) {
    return {
      ok: false,
      error: roundTrip.issues[0]?.message ?? "展开后的内容未通过 KDoc 契约校验",
      degradedKinds,
    };
  }

  return {
    ok: true,
    nodes: pmNodes,
    degradedKinds,
    idMap,
  };
}

/**
 * 静态预检辅助：在不写入文档的前提下检查片段正文在目标 Schema 下的兼容性与降级块列表。
 */
export function analyzeSnippetSchemaCompatibility(
  schema: Schema,
  kdocBody: unknown,
): SnippetSchemaCompatibility {
  const prepared = prepareSnippetCopyNodes(schema, kdocBody, new Set());
  if (!prepared.ok) {
    return {
      valid: false,
      compatible: false,
      degradedKinds: prepared.degradedKinds,
      error: prepared.error,
    };
  }
  return {
    valid: true,
    compatible: prepared.degradedKinds.length === 0,
    degradedKinds: prepared.degradedKinds,
  };
}

/**
 * 规划单步可撤销的复用内容副本插入事务（供 Editor 与 DOM-less 单测共用）。
 */
export function planSnippetCopyInsertTransaction(
  state: EditorState,
  pos: number,
  kdocBody: unknown,
  forceAfter = false,
): PlannedSnippetTransaction {
  const range = insertRangeAt(state.doc, pos, forceAfter);
  const usedIds = collectUsedBlockIds(state.doc, range.from, range.to);
  const prepared = prepareSnippetCopyNodes(state.schema, kdocBody, usedIds, {
    targetContext: resolveNestingContext(state.doc, range.from),
  });
  if (!prepared.ok) {
    return {
      tr: null,
      result: {
        inserted: false,
        degradedKinds: prepared.degradedKinds,
        error: prepared.error,
      },
    };
  }

  const tr = closeHistory(state.tr);
  tr.replaceWith(range.from, range.to, prepared.nodes);
  const insertedEnd =
    range.from + prepared.nodes.reduce((sum, item) => sum + item.nodeSize, 0);
  tr.setSelection(
    TextSelection.near(
      tr.doc.resolve(Math.min(insertedEnd, tr.doc.content.size)),
      -1,
    ),
  );
  return {
    tr,
    result: {
      inserted: true,
      degradedKinds: prepared.degradedKinds,
    },
  };
}

/**
 * 规划单步可撤销的 `snippetRef` 原地解除关联（转为可编辑内容）事务。
 */
export function planSnippetDetachTransaction(
  state: EditorState,
  blockId: string,
  kdocBody: unknown,
): PlannedSnippetTransaction {
  if (!blockId) {
    return {
      tr: null,
      result: {
        inserted: false,
        degradedKinds: [],
        error: "缺少待解除关联的块标识",
      },
    };
  }

  let targetPos: number | null = null;
  let targetSize = 0;
  state.doc.descendants((node, pos) => {
    if (node.type.name === "snippetRef" && node.attrs?.id === blockId) {
      targetPos = pos;
      targetSize = node.nodeSize;
      return false;
    }
    return true;
  });

  if (targetPos === null || targetSize <= 0) {
    return {
      tr: null,
      result: {
        inserted: false,
        degradedKinds: [],
        error: "未找到指定的关联引用块",
      },
    };
  }

  const targetEnd = targetPos + targetSize;
  const usedIds = collectUsedBlockIds(state.doc, targetPos, targetEnd);
  const prepared = prepareSnippetCopyNodes(state.schema, kdocBody, usedIds, {
    targetContext: resolveNestingContext(state.doc, targetPos),
  });
  if (!prepared.ok) {
    return {
      tr: null,
      result: {
        inserted: false,
        degradedKinds: prepared.degradedKinds,
        error: prepared.error,
      },
    };
  }

  const tr = closeHistory(state.tr);
  tr.replaceWith(targetPos, targetEnd, prepared.nodes);
  const replacedEnd =
    targetPos + prepared.nodes.reduce((sum, item) => sum + item.nodeSize, 0);
  tr.setSelection(
    TextSelection.near(
      tr.doc.resolve(Math.min(replacedEnd, tr.doc.content.size)),
      -1,
    ),
  );
  return {
    tr,
    result: {
      inserted: true,
      degradedKinds: prepared.degradedKinds,
    },
  };
}
