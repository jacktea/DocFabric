import {
  advanceHeadingCounters,
  MAX_INCLUDE_DEPTH,
  normalizeHeadingLevel,
  type KDocNode,
} from "@docfabric/kdoc-renderer";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import {
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import {
  canEditBlockAt,
  getBlockPermissionVersion,
} from "./blockPermission.ts";
import {
  HEADING_NUMBERING_REFRESH_META,
  advanceIncludeRecursionGuard,
  applyHeadingOffset,
  checkIncludeGuardViolation,
  createIncludeRecursionGuard,
  getDocumentIncludeResolvedMap,
  getDocumentIncludeVersion,
  readDocumentIncludeTarget,
  type DocumentIncludeCacheEntry,
  type IncludeRecursionGuard,
} from "./documentIncludeState.ts";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { openNumberingPopover } from "./numberingPopover.ts";

export const MAX_HEADING_NUMBER_START = 9_007_199_254_740_991;

export const headingNumberingKey = new PluginKey<DecorationSet>(
  "kdocHeadingNumbering",
);

export function isValidHeadingNumberStart(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_HEADING_NUMBER_START
  );
}

export interface HeadingNumberEntry {
  pos: number;
  blockId: string;
  level: number;
  label: string;
  currentSegment: number;
  hasExplicitStart: boolean;
}

export interface ComputeHeadingNumbersPmOptions {
  /** Whether resolved documentInclude headings advance numbering (default true). */
  includeEmbeddedHeadings?: boolean;
  /** Resolved documentInclude entries keyed by target refKey. */
  resolvedIncludes?: ReadonlyMap<string, DocumentIncludeCacheEntry>;
  /** Maximum documentInclude recursion depth (default MAX_INCLUDE_DEPTH = 16). */
  maxIncludeDepth?: number;
}

function advanceCountersForEmbeddedContent(
  nodes: readonly KDocNode[],
  counters: number[],
  guard: IncludeRecursionGuard,
  resolvedIncludes: ReadonlyMap<string, DocumentIncludeCacheEntry>,
  maxIncludeDepth: number,
) {
  for (const node of nodes) {
    if (node.type === "codeBlock") continue;
    if (node.type === "heading") {
      if (node.attrs?.numbering === true) {
        const effectiveLevel = applyHeadingOffset(
          node.attrs?.level,
          guard.headingOffset,
        );
        advanceHeadingCounters(
          counters,
          effectiveLevel,
          isValidHeadingNumberStart(node.attrs?.numberingStart)
            ? node.attrs.numberingStart
            : undefined,
        );
      }
      continue;
    }
    if (node.type === "documentInclude") {
      const target = readDocumentIncludeTarget(
        (node.attrs ?? {}) as Record<string, unknown>,
      );
      if (!target) continue;
      if (checkIncludeGuardViolation(target, guard, maxIncludeDepth)) continue;
      const entry = resolvedIncludes.get(target.refKey);
      if (!entry || entry.unavailableReason || !Array.isArray(entry.content)) {
        continue;
      }
      const nextGuard = advanceIncludeRecursionGuard(guard, target);
      advanceCountersForEmbeddedContent(
        entry.content,
        counters,
        nextGuard,
        resolvedIncludes,
        maxIncludeDepth,
      );
      continue;
    }
    if (Array.isArray(node.content) && node.content.length > 0) {
      advanceCountersForEmbeddedContent(
        node.content,
        counters,
        guard,
        resolvedIncludes,
        maxIncludeDepth,
      );
    }
  }
}

/**
 * Walk a ProseMirror document and compute multi-level heading numbers (`"1"`,
 * `"1.1"`, `"1.1.1"`) for every `heading` with `attrs.numbering === true`,
 * using the shared `advanceHeadingCounters` algorithm from `@docfabric/kdoc-renderer`.
 */
export function computeHeadingNumbersFromPmDoc(
  doc: ProseMirrorNode,
  options?: ComputeHeadingNumbersPmOptions,
): Map<number, HeadingNumberEntry> {
  const result = new Map<number, HeadingNumberEntry>();
  const counters = [0, 0, 0, 0, 0, 0];
  const includeEmbeddedHeadings = options?.includeEmbeddedHeadings !== false;
  const resolvedIncludes = options?.resolvedIncludes;
  const maxIncludeDepth = options?.maxIncludeDepth ?? MAX_INCLUDE_DEPTH;

  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") return false;
    if (node.type.name === "heading") {
      if (node.attrs?.numbering === true) {
        const level = normalizeHeadingLevel(node.attrs?.level);
        const hasExplicitStart = isValidHeadingNumberStart(
          node.attrs?.numberingStart,
        );
        const label = advanceHeadingCounters(
          counters,
          level,
          hasExplicitStart ? node.attrs.numberingStart : undefined,
        );
        const blockId =
          typeof node.attrs?.id === "string" && node.attrs.id
            ? node.attrs.id
            : `h-${pos}`;
        result.set(pos, {
          pos,
          blockId,
          level,
          label,
          currentSegment: counters[level - 1] || 1,
          hasExplicitStart,
        });
      }
      return false;
    }
    if (
      node.type.name === "documentInclude" &&
      includeEmbeddedHeadings &&
      resolvedIncludes &&
      resolvedIncludes.size > 0
    ) {
      const target = readDocumentIncludeTarget(
        node.attrs as Record<string, unknown>,
      );
      if (target) {
        const guard = createIncludeRecursionGuard(0);
        if (!checkIncludeGuardViolation(target, guard, maxIncludeDepth)) {
          const entry = resolvedIncludes.get(target.refKey);
          if (
            entry &&
            !entry.unavailableReason &&
            Array.isArray(entry.content)
          ) {
            advanceCountersForEmbeddedContent(
              entry.content,
              counters,
              advanceIncludeRecursionGuard(guard, target),
              resolvedIncludes,
              maxIncludeDepth,
            );
          }
        }
      }
      return false;
    }
    return true;
  });

  return result;
}

/**
 * Preview what the multi-level number at `headingPos` would be if its
 * `numberingStart` were set to `nextNumber`.
 */
export function previewHeadingNumberAtPos(
  doc: ProseMirrorNode,
  headingPos: number,
  nextNumber: number,
): string {
  const counters = [0, 0, 0, 0, 0, 0];
  let preview = String(nextNumber);

  doc.descendants((node, pos) => {
    if (pos > headingPos) return false;
    if (node.type.name === "codeBlock") return false;
    if (node.type.name === "heading") {
      if (pos === headingPos) {
        const level = normalizeHeadingLevel(node.attrs?.level);
        preview = advanceHeadingCounters(counters, level, nextNumber);
        return false;
      }
      if (node.attrs?.numbering === true) {
        const level = normalizeHeadingLevel(node.attrs?.level);
        advanceHeadingCounters(
          counters,
          level,
          isValidHeadingNumberStart(node.attrs?.numberingStart)
            ? node.attrs.numberingStart
            : undefined,
        );
      }
      return false;
    }
    return true;
  });

  return preview;
}

export function toggleHeadingNumbering(
  state: EditorState,
  headingPos: number,
): Transaction | null {
  if (
    !Number.isInteger(headingPos) ||
    headingPos < 0 ||
    headingPos >= state.doc.content.size ||
    !canEditBlockAt(state, headingPos)
  ) {
    return null;
  }
  const node = state.doc.nodeAt(headingPos);
  if (!node || node.type.name !== "heading") return null;
  const nextNumbering = node.attrs?.numbering !== true;
  return closeHistory(
    state.tr.setNodeMarkup(headingPos, undefined, {
      ...node.attrs,
      numbering: nextNumbering ? true : undefined,
      ...(nextNumbering ? {} : { numberingStart: undefined }),
    }),
  );
}

export function setHeadingNumberingStart(
  state: EditorState,
  headingPos: number,
  nextNumber: number,
): Transaction | null {
  if (!isValidHeadingNumberStart(nextNumber)) return null;
  if (
    !Number.isInteger(headingPos) ||
    headingPos < 0 ||
    headingPos >= state.doc.content.size ||
    !canEditBlockAt(state, headingPos)
  ) {
    return null;
  }
  const node = state.doc.nodeAt(headingPos);
  if (!node || node.type.name !== "heading") return null;
  if (
    node.attrs?.numbering === true &&
    node.attrs?.numberingStart === nextNumber
  ) {
    return null;
  }
  return closeHistory(
    state.tr.setNodeMarkup(headingPos, undefined, {
      ...node.attrs,
      numbering: true,
      numberingStart: nextNumber,
    }),
  );
}

export function clearHeadingNumberingStart(
  state: EditorState,
  headingPos: number,
): Transaction | null {
  if (
    !Number.isInteger(headingPos) ||
    headingPos < 0 ||
    headingPos >= state.doc.content.size ||
    !canEditBlockAt(state, headingPos)
  ) {
    return null;
  }
  const node = state.doc.nodeAt(headingPos);
  if (!node || node.type.name !== "heading") return null;
  if (!isValidHeadingNumberStart(node.attrs?.numberingStart)) return null;
  return closeHistory(
    state.tr.setNodeMarkup(headingPos, undefined, {
      ...node.attrs,
      numbering: true,
      numberingStart: undefined,
    }),
  );
}

export function disableHeadingNumbering(
  state: EditorState,
  headingPos: number,
): Transaction | null {
  if (
    !Number.isInteger(headingPos) ||
    headingPos < 0 ||
    headingPos >= state.doc.content.size ||
    !canEditBlockAt(state, headingPos)
  ) {
    return null;
  }
  const node = state.doc.nodeAt(headingPos);
  if (!node || node.type.name !== "heading") return null;
  if (
    node.attrs?.numbering !== true &&
    !isValidHeadingNumberStart(node.attrs?.numberingStart)
  ) {
    return null;
  }
  return closeHistory(
    state.tr.setNodeMarkup(headingPos, undefined, {
      ...node.attrs,
      numbering: undefined,
      numberingStart: undefined,
    }),
  );
}

function resolveLiveHeadingPos(
  doc: ProseMirrorNode,
  widgetPos: number,
): number | null {
  if (widgetPos < 0 || widgetPos > doc.content.size) return null;
  const $pos = doc.resolve(widgetPos);
  for (let d = $pos.depth; d >= 1; d -= 1) {
    if ($pos.node(d).type.name === "heading") {
      return $pos.before(d);
    }
  }
  return null;
}

export interface HeadingNumberingPluginOptions {
  /** Dynamic ref controlling whether resolved documentInclude headings join numbering (default true). */
  includeEmbeddedHeadingsRef?: { current: boolean };
}

export function buildHeadingNumberingDecorations(
  state: EditorState,
  options?: { includeEmbeddedHeadings?: boolean },
): DecorationSet {
  const resolvedIncludes = getDocumentIncludeResolvedMap(state);
  const includeEmbeddedHeadings = options?.includeEmbeddedHeadings !== false;
  const entries = computeHeadingNumbersFromPmDoc(state.doc, {
    includeEmbeddedHeadings,
    resolvedIncludes,
  });
  if (entries.size === 0) return DecorationSet.empty;

  const decorations: Decoration[] = [];
  for (const entry of entries.values()) {
    const canEdit = canEditBlockAt(state, entry.pos);
    decorations.push(
      Decoration.widget(
        entry.pos + 1,
        (view: EditorView, getPos: () => number | undefined) => {
          const button = view.dom.ownerDocument.createElement("button");
          button.type = "button";
          button.className = "kdoc-heading-number kdoc-heading-number-btn";
          button.setAttribute("contenteditable", "false");
          button.setAttribute("data-heading-pos", String(entry.pos));
          button.setAttribute("data-heading-number", entry.label);
          button.setAttribute("aria-haspopup", "dialog");
          button.setAttribute("aria-expanded", "false");
          button.setAttribute(
            "aria-label",
            `标题编号 ${entry.label}，点击调整编号`,
          );
          button.textContent = entry.label;
          if (!view.editable || !canEdit) {
            button.disabled = true;
            button.tabIndex = -1;
          }
          button.addEventListener("mousedown", (event) => {
            event.preventDefault();
          });
          button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!view.editable) return;
            const widgetPos = getPos();
            if (typeof widgetPos !== "number") return;
            const headingPos = resolveLiveHeadingPos(view.state.doc, widgetPos);
            if (headingPos === null || !canEditBlockAt(view.state, headingPos))
              return;
            const liveEntries = computeHeadingNumbersFromPmDoc(view.state.doc);
            const liveEntry = liveEntries.get(headingPos);
            if (!liveEntry) return;

            const actions = [
              {
                id: "restart",
                label: "重新开始编号（设为 1）",
                hint: previewHeadingNumberAtPos(view.state.doc, headingPos, 1),
                onSelect: () => {
                  const tr = setHeadingNumberingStart(
                    view.state,
                    headingPos,
                    1,
                  );
                  if (tr) view.dispatch(tr);
                },
              },
              ...(liveEntry.hasExplicitStart
                ? [
                    {
                      id: "auto",
                      label: "恢复自动续编",
                      onSelect: () => {
                        const tr = clearHeadingNumberingStart(
                          view.state,
                          headingPos,
                        );
                        if (tr) view.dispatch(tr);
                      },
                    },
                  ]
                : []),
              {
                id: "disable",
                label: "取消标题编号",
                danger: true,
                onSelect: () => {
                  const tr = disableHeadingNumbering(view.state, headingPos);
                  if (tr) view.dispatch(tr);
                },
              },
            ];

            openNumberingPopover({
              view,
              marker: button,
              ariaLabel: `调整标题编号（当前 ${liveEntry.label}）`,
              initialNumber: liveEntry.currentSegment,
              maxNumber: MAX_HEADING_NUMBER_START,
              previewNumber: (val) =>
                previewHeadingNumberAtPos(view.state.doc, headingPos, val),
              actions,
              onSubmitNumber: (val) => {
                const tr = setHeadingNumberingStart(
                  view.state,
                  headingPos,
                  val,
                );
                if (tr) {
                  view.dispatch(tr);
                  return true;
                }
                return false;
              },
            });
          });
          return button;
        },
        {
          side: -1,
          ignoreSelection: true,
          key: `hn-${entry.blockId}-${entry.level}-${entry.label}-${entry.hasExplicitStart ? 1 : 0}-${canEdit ? 1 : 0}`,
          stopEvent: (event) => {
            const target = event.target as HTMLElement | null;
            return Boolean(target?.closest?.(".kdoc-heading-number-btn"));
          },
        },
      ),
    );
  }

  return DecorationSet.create(state.doc, decorations);
}

/**
 * ProseMirror plugin rendering interactive clickable heading numbers via
 * non-persisted `contenteditable="false"` Widget Decorations.
 */
export function headingNumberingPlugin(
  options?: HeadingNumberingPluginOptions,
): Plugin {
  const isIncludeEnabled = () =>
    options?.includeEmbeddedHeadingsRef
      ? options.includeEmbeddedHeadingsRef.current !== false
      : true;
  return new Plugin<DecorationSet>({
    key: headingNumberingKey,
    // P8-T019: cached per document version; cursor-only transactions are free.
    state: {
      init: (_config, state) =>
        buildHeadingNumberingDecorations(state, {
          includeEmbeddedHeadings: isIncludeEnabled(),
        }),
      apply(tr, value, oldState, newState) {
        if (
          !tr.docChanged &&
          !tr.getMeta(HEADING_NUMBERING_REFRESH_META) &&
          getBlockPermissionVersion(oldState) ===
            getBlockPermissionVersion(newState) &&
          getDocumentIncludeVersion(oldState) ===
            getDocumentIncludeVersion(newState)
        ) {
          return value;
        }
        return buildHeadingNumberingDecorations(newState, {
          includeEmbeddedHeadings: isIncludeEnabled(),
        });
      },
    },
    props: {
      decorations(state) {
        return headingNumberingKey.getState(state) ?? DecorationSet.empty;
      },
    },
  });
}
