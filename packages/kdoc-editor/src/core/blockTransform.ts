import type { JSONContent } from "@tiptap/core";
import {
  NodeSelection,
  Selection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { KdocStructureConstraint } from "@docfabric/kdoc-tiptap/permissions";
import { canEditBlockAt } from "./blockPermission.ts";
import type { EditorBlockRestriction } from "./extensions.ts";
import { canConvertBlockAt } from "./nestingPolicy.ts";

/**
 * P2-T021 block-menu “转换为” — pure conversion rules for the ten KDoc block
 * kinds reachable from the block handle menu. Input/output use the editor
 * (Tiptap) JSON shape: the block id lives in `attrs.id`.
 *
 * Frozen invariants (recorded in docs/issues/evidence/P2-T021.md):
 * - **Block id stability**: the FIRST replacement node inherits the original
 *   block id, so a copied block link keeps resolving after a conversion. Brand
 *   new inner nodes (list items, wrapped paragraphs) carry `id: null` and get
 *   their stable id from the existing draftHistoryAndIds appendTransaction.
 * - **Attribute preservation**: paragraph↔heading keep the exact inline
 *   content (text + marks); list↔list conversions keep every item id and the
 *   nested structure; quote↔callout swaps the type in place and only manages
 *   `kind`; conversions INTO codeBlock flatten to plain text (codeText allows
 *   no marks) while blocks that cannot melt into text (tables, reference
 *   leaves) stay untouched as following siblings — never dropped.
 * - **KDoc legality**: results satisfy the KDoc schema exactly (orderedList
 *   always carries `start ≥ 1`, taskItem always carries `checked`,
 *   callout `kind` stays inside the four-value enum, empty text runs are
 *   omitted because codeText requires minLength 1).
 */

export type BlockConvertTarget =
  | "paragraph"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "heading-4"
  | "orderedList"
  | "bulletList"
  | "taskList"
  | "codeBlock"
  | "mermaidBlock"
  | "blockquote"
  | "callout";

export interface ConvertOptions {
  /** Callout kind to apply when the TARGET is a callout (KDoc enum; default info). */
  calloutKind?: "info" | "tip" | "warning" | "danger";
}

const LIST_KINDS = new Set(["bulletList", "orderedList", "taskList"]);
const CONTAINER_KINDS = new Set(["blockquote", "callout"]);
const TEXT_KINDS = new Set(["paragraph", "heading", "codeBlock"]);

/** Block types the convert submenu offers for; others hide the entry. */
const CONVERTIBLE_KINDS = new Set([
  "paragraph",
  "heading",
  "orderedList",
  "bulletList",
  "taskList",
  "codeBlock",
  "mermaidBlock",
  "blockquote",
  "callout",
]);
export const isConvertibleBlock = (typeName: string): boolean =>
  CONVERTIBLE_KINDS.has(typeName);

/** Ordered/bullet lists share the listItem+ shape and retype in place. */
const listShape = (type: string): "list" | "task" | null =>
  type === "taskList" ? "task" : LIST_KINDS.has(type) ? "list" : null;

const targetOf = (
  target: BlockConvertTarget,
): {
  type: string;
  level?: number;
} =>
  target.startsWith("heading-")
    ? { type: "heading", level: Number(target.slice("heading-".length)) }
    : { type: target };

/** Drop undefined values — nodeFromJSON/wire attrs must stay exact. */
const cleanAttrs = (attrs: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(attrs).filter(([, value]) => value !== undefined),
  );

const textRuns = (text: string): JSONContent[] =>
  text ? [{ type: "text", text }] : [];

/** Plain text of inline content: hardBreak → "\n", mention → @user, marks off. */
export const inlineToText = (inline: JSONContent[] | undefined): string =>
  (inline ?? [])
    .map((run) =>
      run.type === "hardBreak"
        ? "\n"
        : run.type === "mention"
          ? `@${run.attrs?.userId ?? ""}`
          : run.type === "inlineMath"
            ? `$${String(run.attrs?.latex ?? "")}$`
            : (run.text ?? ""),
    )
    .join("");

/**
 * Depth-first expansion of lists/containers into plain blocks. Item ids and
 * every inner block id are preserved; taskItem `checked` has no equivalent
 * outside task lists and is dropped (recorded semantic loss).
 */
export function flattenBlocks(node: JSONContent): JSONContent[] {
  const type = node.type ?? "";
  if (LIST_KINDS.has(type))
    return (node.content ?? []).flatMap((item) =>
      (item.content ?? []).flatMap(flattenBlocks),
    );
  if (CONTAINER_KINDS.has(type))
    return (node.content ?? []).flatMap(flattenBlocks);
  return [node];
}

/** paragraph/heading JSON for one part, keeping its inline content and id. */
function flowToTextBlock(
  part: JSONContent,
  type: "paragraph" | "heading",
  level?: number,
  extraHeadingAttrs?: { numbering?: boolean; numberingStart?: number },
): JSONContent | null {
  const headingAttrs =
    type === "heading" && extraHeadingAttrs
      ? {
          ...(extraHeadingAttrs.numbering ? { numbering: true } : {}),
          ...(extraHeadingAttrs.numbering &&
          typeof extraHeadingAttrs.numberingStart === "number"
            ? { numberingStart: extraHeadingAttrs.numberingStart }
            : {}),
        }
      : {};
  if (part.type === "paragraph" || part.type === "heading")
    return {
      type,
      attrs: cleanAttrs({ id: part.attrs?.id, level, ...headingAttrs }),
      content: part.content ?? [],
    };
  if (part.type === "codeBlock")
    return {
      type,
      attrs: cleanAttrs({ id: part.attrs?.id, level, ...headingAttrs }),
      content: textRuns(inlineToText(part.content)),
    };
  if (part.type === "mermaidBlock")
    return {
      type,
      attrs: cleanAttrs({ id: part.attrs?.id, level, ...headingAttrs }),
      content: textRuns(
        typeof part.attrs?.code === "string" ? part.attrs.code : "",
      ),
    };
  return null;
}

/**
 * Convert one top-level block JSON into its replacement block(s). The result
 * is always non-empty; dispatch via `tr.replaceWith(pos, pos + node.nodeSize,
 * result.map(schema.nodeFromJSON))`.
 */
export function convertBlock(
  source: JSONContent,
  target: BlockConvertTarget,
  options: ConvertOptions = {},
): JSONContent[] {
  const id = (source.attrs?.id as string | undefined) ?? null;
  const sourceType = source.type ?? "";
  const { type: targetType, level: targetLevel } = targetOf(target);
  const textTarget = targetType === "paragraph" || targetType === "heading";
  const sourceList = listShape(sourceType);
  const targetList = listShape(targetType);
  const sourceIsContainer = CONTAINER_KINDS.has(sourceType);
  const targetIsContainer = CONTAINER_KINDS.has(targetType);

  // 0) Heading ↔ orderedList coexistence: toggling "orderedList" on a heading
  //    toggles `numbering` in place while preserving heading level and id.
  if (sourceType === "heading" && targetType === "orderedList") {
    const nextNumbering = source.attrs?.numbering !== true;
    const nextAttrs: Record<string, unknown> = {
      ...source.attrs,
      id,
    };
    if (nextNumbering) {
      nextAttrs.numbering = true;
    } else {
      delete nextAttrs.numbering;
      delete nextAttrs.numberingStart;
    }
    return [{ ...source, type: "heading", attrs: nextAttrs }];
  }

  // 1) In-place retype — the content shape is identical, so text, marks and
  //    EVERY descendant id survive untouched.
  if (
    (textTarget && (sourceType === "paragraph" || sourceType === "heading")) ||
    (sourceList !== null && sourceList === targetList) ||
    (sourceIsContainer && targetIsContainer)
  ) {
    const nextAttrs: Record<string, unknown> = { ...source.attrs, id };
    if (targetType === "heading") nextAttrs.level = targetLevel;
    else {
      delete nextAttrs.level;
      delete nextAttrs.numbering;
      delete nextAttrs.numberingStart;
    }
    if (targetType === "orderedList")
      nextAttrs.start = (source.attrs?.start as number | undefined) ?? 1;
    else delete nextAttrs.start;
    if (targetType === "callout")
      nextAttrs.kind =
        sourceType === "callout"
          ? source.attrs?.kind
          : (options.calloutKind ?? "info");
    else delete nextAttrs.kind;
    return [{ ...source, type: targetType, attrs: nextAttrs }];
  }

  // 2) → paragraph / heading from a code block, mermaid block, list, quote or callout.
  if (textTarget) {
    if (sourceType === "codeBlock")
      return [
        {
          type: targetType,
          attrs: cleanAttrs({ id, level: targetLevel }),
          content: textRuns(inlineToText(source.content)),
        },
      ];
    if (sourceType === "mermaidBlock")
      return [
        {
          type: targetType,
          attrs: cleanAttrs({ id, level: targetLevel }),
          content: textRuns(
            typeof source.attrs?.code === "string" ? source.attrs.code : "",
          ),
        },
      ];
    const out: JSONContent[] = [];
    const singleOrderedToHeading =
      sourceType === "orderedList" &&
      targetType === "heading" &&
      (source.content?.length ?? 0) === 1;
    const orderedHeadingAttrs = singleOrderedToHeading
      ? {
          numbering: true,
          ...(typeof source.attrs?.start === "number" &&
          Number.isSafeInteger(source.attrs.start) &&
          source.attrs.start > 1
            ? { numberingStart: source.attrs.start }
            : {}),
        }
      : undefined;
    let first = true;
    for (const part of flattenBlocks(source)) {
      const flowed = flowToTextBlock(
        part,
        targetType as "paragraph" | "heading",
        targetLevel,
        first ? orderedHeadingAttrs : undefined,
      );
      if (flowed) {
        if (first) {
          flowed.attrs = { ...flowed.attrs, id };
          first = false;
        }
        out.push(flowed);
      } else {
        out.push(part);
      }
    }
    return out;
  }

  // 3) → codeBlock: one code block with the plain text of every flowed part
  //    (joined by newlines, marks stripped); non-text parts stay as siblings.
  if (targetType === "codeBlock") {
    if (sourceType === "mermaidBlock") {
      return [
        {
          type: "codeBlock",
          attrs: cleanAttrs({ id, language: "mermaid" }),
          content: textRuns(
            typeof source.attrs?.code === "string" ? source.attrs.code : "",
          ),
        },
      ];
    }
    const parts = flattenBlocks(source);
    const text = parts
      .filter((part) => TEXT_KINDS.has(part.type ?? ""))
      .map((part) => inlineToText(part.content))
      .join("\n");
    const siblings = parts.filter((part) => !TEXT_KINDS.has(part.type ?? ""));
    return [
      {
        type: "codeBlock",
        attrs: cleanAttrs({
          id,
          language: source.attrs?.language as string | undefined,
        }),
        content: textRuns(text),
      },
      ...siblings,
    ];
  }

  // 3b) → mermaidBlock: convert codeBlock / text blocks directly into a Mermaid diagram block.
  if (targetType === "mermaidBlock") {
    if (sourceType === "mermaidBlock") {
      return [
        {
          type: "mermaidBlock",
          attrs: cleanAttrs({
            id,
            code:
              typeof source.attrs?.code === "string" ? source.attrs.code : "",
            align: source.attrs?.align,
          }),
        },
      ];
    }
    const parts = flattenBlocks(source);
    const text = parts
      .filter((part) => TEXT_KINDS.has(part.type ?? ""))
      .map((part) => inlineToText(part.content))
      .join("\n");
    const siblings = parts.filter((part) => !TEXT_KINDS.has(part.type ?? ""));
    return [
      {
        type: "mermaidBlock",
        attrs: cleanAttrs({ id, code: text }),
      },
      ...siblings,
    ];
  }

  // 4) → lists.
  if (targetList) {
    const item = (
      content: JSONContent[],
      itemId: string | null | undefined,
    ) => ({
      type: targetType === "taskList" ? "taskItem" : "listItem",
      attrs: cleanAttrs({
        id: itemId,
        checked: targetType === "taskList" ? false : undefined,
      }),
      content,
    });
    if (sourceList !== null) {
      // task↔bullet/ordered: items retype one by one — item ids, nested
      // lists and inner blocks survive; taskItem `checked` is dropped.
      return [
        {
          type: targetType,
          attrs: cleanAttrs({
            id,
            start:
              targetType === "orderedList"
                ? ((source.attrs?.start as number | undefined) ?? 1)
                : undefined,
          }),
          content: (source.content ?? []).map((entry) =>
            item(entry.content ?? [], entry.attrs?.id as string | undefined),
          ),
        },
      ];
    }
    if (TEXT_KINDS.has(sourceType) || sourceType === "mermaidBlock") {
      // One item wrapping one paragraph; headings demote to a paragraph
      // inside the item (a heading is a top-level structure), inline kept.
      const inner =
        sourceType === "codeBlock" || sourceType === "mermaidBlock"
          ? {
              type: "paragraph",
              attrs: {},
              content: textRuns(
                sourceType === "mermaidBlock"
                  ? typeof source.attrs?.code === "string"
                    ? source.attrs.code
                    : ""
                  : inlineToText(source.content),
              ),
            }
          : {
              ...source,
              type: "paragraph",
              attrs: cleanAttrs({ id: null }),
            };
      return [
        {
          type: targetType,
          attrs: cleanAttrs({
            id,
            start: targetType === "orderedList" ? 1 : undefined,
          }),
          content: [item([inner], null)],
        },
      ];
    }
    // quote/callout → list: one item per inner block; inner ids stay.
    return [
      {
        type: targetType,
        attrs: cleanAttrs({
          id,
          start: targetType === "orderedList" ? 1 : undefined,
        }),
        content: (source.content ?? []).map((inner) => item([inner], null)),
      },
    ];
  }

  // 5) → quote / callout.
  const kind =
    targetType === "callout" ? (options.calloutKind ?? "info") : undefined;
  if (sourceList !== null) {
    // Items hoist into the container; inner block ids and nesting survive.
    return [
      {
        type: targetType,
        attrs: cleanAttrs({ id, kind }),
        content: (source.content ?? []).flatMap((entry) => entry.content ?? []),
      },
    ];
  }
  const inner =
    source.type === "codeBlock" || source.type === "mermaidBlock"
      ? {
          type: "paragraph",
          attrs: {},
          content: textRuns(
            source.type === "mermaidBlock"
              ? typeof source.attrs?.code === "string"
                ? source.attrs.code
                : ""
              : inlineToText(source.content),
          ),
        }
      : {
          ...source,
          type: "paragraph",
          attrs: cleanAttrs({ id: null }),
        };
  return [
    {
      type: targetType,
      attrs: cleanAttrs({ id, kind }),
      content: [inner],
    },
  ];
}

/**
 * 将选区显式落在 `[blockPos, blockEnd]` 范围之内（优先保留在块内的相对偏移），
 * 防止块转换或块移动时 ProseMirror 把选区默认推进下一个相邻块。
 */
export function selectBlockInTransaction(
  tr: Transaction,
  blockPos: number,
  blockEnd: number,
  relOffset = 1,
): Transaction {
  const docSize = tr.doc.content.size;
  const clampedStart = Math.max(0, Math.min(blockPos, docSize));
  const clampedEnd = Math.max(clampedStart, Math.min(blockEnd, docSize));
  const node = tr.doc.nodeAt(clampedStart);
  if (!node) return tr;
  if (node.isAtom) {
    try {
      return tr.setSelection(NodeSelection.create(tr.doc, clampedStart));
    } catch {
      return tr;
    }
  }
  const innerLimit = Math.max(clampedStart + 1, clampedEnd - 1);
  const hint = Math.max(
    clampedStart + 1,
    Math.min(clampedStart + Math.max(1, relOffset), innerLimit),
  );
  const firstCandidate = Selection.near(
    tr.doc.resolve(Math.min(hint, docSize)),
    -1,
  );
  if (firstCandidate.from >= clampedStart && firstCandidate.to <= clampedEnd) {
    return tr.setSelection(firstCandidate);
  }
  const forwardCandidate = Selection.near(
    tr.doc.resolve(Math.min(clampedStart + 1, docSize)),
    1,
  );
  if (
    forwardCandidate.from >= clampedStart &&
    forwardCandidate.to <= clampedEnd
  ) {
    return tr.setSelection(forwardCandidate);
  }
  return tr;
}

/**
 * 生成“转换为”事务，并把操作焦点保持在转换后的当前块内部。
 * 若原块不可转换、位置非法或违反嵌套约束（例如深度 3 容器内转成结构容器）则返回 null。
 */
export function planBlockConvert(
  state: EditorState,
  pos: number,
  target: BlockConvertTarget,
  options: ConvertOptions = {},
  restriction?: EditorBlockRestriction,
  structureConstraint?: KdocStructureConstraint,
): Transaction | null {
  const node = state.doc.nodeAt(pos);
  if (!node || !isConvertibleBlock(node.type.name)) return null;
  if (!canEditBlockAt(state, pos)) return null;
  if (
    !canConvertBlockAt(state, pos, target, restriction, structureConstraint)
  ) {
    return null;
  }
  const inNode =
    state.selection.from >= pos && state.selection.from < pos + node.nodeSize;
  const relOffset = inNode ? Math.max(1, state.selection.from - pos) : 1;
  const replacements = convertBlock(node.toJSON(), target, options);
  const newNodes = replacements.map((replacement) =>
    state.schema.nodeFromJSON(replacement),
  );
  if (newNodes.length === 0) return null;
  const tr = state.tr.replaceWith(pos, pos + node.nodeSize, newNodes);
  const totalSize = newNodes.reduce((sum, item) => sum + item.nodeSize, 0);
  const firstEnd = pos + newNodes[0].nodeSize;
  selectBlockInTransaction(
    tr,
    pos,
    pos + totalSize,
    Math.min(relOffset, Math.max(1, firstEnd - pos - 1)),
  );
  return tr;
}
