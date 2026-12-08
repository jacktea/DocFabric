// ProseMirror 纯视图层批注高亮插件（ADR-062 D1 / P2-T117）。
// 仅在 EditorState 插件状态中维护 Decoration.inline / Decoration.node：
// 1. 绝不写入 KDoc JSON 或节点属性；
// 2. 全部状态刷新事务显式设置 addToHistory: false，零撤销栈污染、零 onUpdate 脏标志；
// 3. 支持未解决、重叠加深、选中激活、已解决临时聚焦、脉冲定位与正文点击命中识别。
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { StepMap } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  resolveAnnotationAnchors,
  type AnnotationAnchor,
  type AnnotationHighlightRange,
  type AnnotationThreadInput,
  type AnnotationThreadStatus,
  type ResolvedAnnotationAnchor,
  type ResolvedAnnotationState,
} from "./annotationAnchor.ts";
import { revealTabSection } from "./tabsNodeView.ts";

export const annotationHighlightKey =
  new PluginKey<AnnotationHighlightPluginState>("annotationHighlight");

export interface AnnotationHighlightPluginState {
  threads: readonly AnnotationThreadInput[];
  activeThreadId: string | null;
  focusedResolvedThreadId: string | null;
  pulseThreadId: string | null;
  draftPulse: boolean;
  resolved: readonly ResolvedAnnotationAnchor[];
  /** 正在起草的新批注锚点；仅用于临时视图高亮，不参与线程命中。 */
  draftAnchor: AnnotationAnchor | null;
  /** 草稿锚点解析后的正文区间；失锚时为空。 */
  draftRanges: readonly AnnotationHighlightRange[];
  /** 最近一次用户编辑事务中因划词正文全部删除而失锚的未解决线程 ID。 */
  deletedTextThreadIds: readonly string[];
  /** 最近一次用户编辑事务中是否将正在起草的划词正文全部删除。 */
  draftTextDeleted: boolean;
}

export interface AnnotationHighlightMeta {
  threads?: readonly AnnotationThreadInput[];
  activeThreadId?: string | null;
  focusedResolvedThreadId?: string | null;
  pulseThreadId?: string | null;
  draftPulse?: boolean;
  /** 传入或清空（null）正在起草的批注锚点临时高亮。 */
  draftAnchor?: AnnotationAnchor | null;
  /** 整篇替换或重置文档时强制基于原始锚点重新解析，不沿用实时映射坐标。 */
  resetLiveAnchors?: boolean;
}

export interface AnnotationClickHit {
  threadId: string;
  status: AnnotationThreadStatus;
  anchor: AnnotationAnchor;
  resolvedState: ResolvedAnnotationState;
  ranges: readonly AnnotationHighlightRange[];
  documentOrder: number;
}

export interface AnnotationSelectContext {
  clientX: number;
  clientY: number;
  rect?: { top: number; left: number; bottom: number; right: number };
}

export interface AnnotationHighlightPluginOptions {
  onSelectThreads?: (
    hits: readonly AnnotationClickHit[],
    context: AnnotationSelectContext,
  ) => void;
}

function toClickHit(item: ResolvedAnnotationAnchor): AnnotationClickHit {
  return {
    threadId: item.threadId,
    status: item.status,
    anchor: item.anchor,
    resolvedState: item.resolvedState,
    ranges: item.ranges,
    documentOrder: item.documentOrder,
  };
}

function isThreadVisible(
  item: ResolvedAnnotationAnchor,
  state: AnnotationHighlightPluginState,
): boolean {
  if (item.resolvedState !== "anchored" || item.ranges.length === 0) {
    return false;
  }
  return (
    item.status === "open" ||
    item.threadId === state.focusedResolvedThreadId ||
    item.threadId === state.pulseThreadId
  );
}

function anchorsEqual(a: AnnotationAnchor, b: AnnotationAnchor): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "block" && b.kind === "block") {
    return (
      a.blockId === b.blockId &&
      a.blockType === b.blockType &&
      a.excerpt === b.excerpt
    );
  }
  if (a.kind === "text_range" && b.kind === "text_range") {
    return (
      a.startBlockId === b.startBlockId &&
      a.endBlockId === b.endBlockId &&
      a.exactText === b.exactText &&
      a.prefix === b.prefix &&
      a.suffix === b.suffix &&
      a.startOffset === b.startOffset &&
      a.endOffset === b.endOffset
    );
  }
  return false;
}

function mapSpanAcrossStep(
  stepMap: StepMap,
  span: { from: number; to: number },
): { from: number; to: number } | null {
  const changes: Array<{
    oldStart: number;
    oldEnd: number;
    newStart: number;
    newEnd: number;
  }> = [];
  stepMap.forEach((oldStart, oldEnd, newStart, newEnd) => {
    changes.push({ oldStart, oldEnd, newStart, newEnd });
  });
  if (changes.length === 0) return span;
  if (changes.length !== 1) {
    const nf = stepMap.map(span.from, 1);
    const nt = stepMap.map(span.to, -1);
    return nt > nf ? { from: nf, to: nt } : null;
  }
  const { oldStart, oldEnd, newStart, newEnd } = changes[0];
  let nf: number;
  let nt: number;
  if (
    oldEnd < span.from ||
    (oldEnd === span.from && oldStart === oldEnd) ||
    oldStart > span.to ||
    (oldStart === span.to && oldStart === oldEnd) ||
    (oldStart === oldEnd && oldStart > span.from && oldStart < span.to)
  ) {
    nf = stepMap.map(span.from, 1);
    nt = stepMap.map(span.to, -1);
  } else if (newEnd === newStart) {
    nf = stepMap.map(span.from, 1);
    nt = stepMap.map(span.to, -1);
  } else if (oldStart <= span.from && oldEnd >= span.to) {
    nf = newStart;
    nt = newEnd;
  } else if (oldStart > span.from && oldEnd < span.to) {
    nf = span.from;
    nt = stepMap.map(span.to, 1);
  } else if (oldStart === span.from && oldEnd < span.to) {
    nf = newStart;
    nt = stepMap.map(span.to, -1);
  } else if (oldStart > span.from && oldEnd === span.to) {
    nf = stepMap.map(span.from, 1);
    nt = newEnd;
  } else {
    nf = stepMap.map(span.from, 1);
    nt = stepMap.map(span.to, -1);
  }
  return nt > nf ? { from: nf, to: nt } : null;
}

function collectTextBlockRangesInSpan(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): AnnotationHighlightRange[] {
  const clampedFrom = Math.max(0, Math.min(doc.content.size, from));
  const clampedTo = Math.max(clampedFrom, Math.min(doc.content.size, to));
  if (clampedTo <= clampedFrom) return [];
  const out: AnnotationHighlightRange[] = [];
  doc.nodesBetween(clampedFrom, clampedTo, (node, pos) => {
    if (!node.isTextblock) return true;
    const blockId = typeof node.attrs?.id === "string" ? node.attrs.id : "";
    const contentStart = pos + 1;
    const contentEnd = pos + node.nodeSize - 1;
    const segFrom = Math.max(clampedFrom, contentStart);
    const segTo = Math.min(clampedTo, contentEnd);
    if (segTo > segFrom) {
      out.push({
        blockId: blockId || `__pos_${pos}`,
        from: segFrom,
        to: segTo,
        kind: "text_range",
      });
    }
    return false;
  });
  return out;
}

function mapTextRangesThroughTransaction(
  tr: Transaction,
  prevRanges: readonly AnnotationHighlightRange[],
): AnnotationHighlightRange[] {
  let spans = prevRanges
    .filter((r) => r.kind === "text_range" && r.to > r.from)
    .map((r) => ({ from: r.from, to: r.to }));
  if (spans.length === 0) return [];
  for (const stepMap of tr.mapping.maps) {
    const nextSpans: Array<{ from: number; to: number }> = [];
    for (const span of spans) {
      const mapped = mapSpanAcrossStep(stepMap, span);
      if (mapped) nextSpans.push(mapped);
    }
    spans = nextSpans;
    if (spans.length === 0) return [];
  }
  const merged: AnnotationHighlightRange[] = [];
  for (const span of spans) {
    for (const seg of collectTextBlockRangesInSpan(
      tr.doc,
      span.from,
      span.to,
    )) {
      const last = merged[merged.length - 1];
      if (last && last.blockId === seg.blockId && seg.from <= last.to) {
        last.to = Math.max(last.to, seg.to);
      } else {
        merged.push({ ...seg });
      }
    }
  }
  return merged;
}

function areRangesValidInDoc(
  doc: ProseMirrorNode,
  ranges: readonly AnnotationHighlightRange[],
): boolean {
  if (ranges.length === 0) return false;
  const max = doc.content.size;
  return ranges.every((r) => r.from >= 0 && r.to > r.from && r.to <= max);
}

function sortResolvedAnchors(
  items: readonly ResolvedAnnotationAnchor[],
): ResolvedAnnotationAnchor[] {
  return items
    .map((item, inputOrder) => ({ item, inputOrder }))
    .sort((a, b) => {
      if (a.item.resolvedState !== b.item.resolvedState) {
        return a.item.resolvedState === "anchored" ? -1 : 1;
      }
      if (a.item.resolvedState === "anchored") {
        if (a.item.documentOrder !== b.item.documentOrder) {
          return a.item.documentOrder - b.item.documentOrder;
        }
        const aTo = a.item.ranges[0]?.to ?? 0;
        const bTo = b.item.ranges[0]?.to ?? 0;
        if (aTo !== bTo) return aTo - bTo;
      }
      return a.inputOrder - b.inputOrder;
    })
    .map((entry) => entry.item);
}

function resolveWithLivePreservation(
  tr: Transaction,
  threads: readonly AnnotationThreadInput[],
  prevResolved: readonly ResolvedAnnotationAnchor[],
  options: { docChanged: boolean; resetLiveAnchors: boolean },
): {
  resolved: ResolvedAnnotationAnchor[];
  deletedTextThreadIds: string[];
} {
  if (options.resetLiveAnchors) {
    return {
      resolved: resolveAnnotationAnchors(tr.doc, threads),
      deletedTextThreadIds: [],
    };
  }
  const prevById = new Map(prevResolved.map((item) => [item.threadId, item]));
  const deletedTextThreadIds: string[] = [];
  const nextItems: ResolvedAnnotationAnchor[] = [];
  const trackDeleted =
    options.docChanged && tr.getMeta("addToHistory") !== false;

  for (const thread of threads) {
    const prev = prevById.get(thread.threadId);
    const sameAnchor = Boolean(
      prev && anchorsEqual(prev.anchor, thread.anchor),
    );

    if (!options.docChanged) {
      if (
        prev &&
        sameAnchor &&
        prev.resolvedState === "anchored" &&
        areRangesValidInDoc(tr.doc, prev.ranges)
      ) {
        nextItems.push({
          ...prev,
          thread,
          status: thread.status,
        });
      } else {
        const fresh = resolveAnnotationAnchors(tr.doc, [thread])[0];
        if (fresh) nextItems.push(fresh);
      }
      continue;
    }

    if (
      prev &&
      sameAnchor &&
      thread.anchor.kind === "text_range" &&
      prev.resolvedState === "anchored" &&
      prev.ranges.length > 0
    ) {
      const mappedRanges = mapTextRangesThroughTransaction(tr, prev.ranges);
      if (mappedRanges.length > 0) {
        const l1Check = resolveAnnotationAnchors(tr.doc, [thread])[0];
        const tier =
          l1Check &&
          l1Check.resolvedState === "anchored" &&
          l1Check.tier === "L1" &&
          l1Check.ranges.length === mappedRanges.length &&
          l1Check.ranges.every(
            (r, i) =>
              r.from === mappedRanges[i].from && r.to === mappedRanges[i].to,
          )
            ? "L1"
            : prev.tier === "L1"
              ? "L2"
              : prev.tier;
        nextItems.push({
          thread,
          threadId: thread.threadId,
          status: thread.status,
          anchor: thread.anchor,
          resolvedState: "anchored",
          tier,
          ranges: mappedRanges,
          documentOrder: mappedRanges[0].from,
        });
      } else {
        if (trackDeleted && thread.status === "open") {
          deletedTextThreadIds.push(thread.threadId);
        }
        nextItems.push({
          thread,
          threadId: thread.threadId,
          status: thread.status,
          anchor: thread.anchor,
          resolvedState: "detached",
          tier: "L3",
          ranges: [],
          documentOrder: Number.POSITIVE_INFINITY,
        });
      }
      continue;
    }

    const fresh = resolveAnnotationAnchors(tr.doc, [thread])[0];
    if (fresh) nextItems.push(fresh);
  }

  return {
    resolved: sortResolvedAnchors(nextItems),
    deletedTextThreadIds,
  };
}

const ANNOTATION_DRAFT_THREAD_ID = "__annotation_draft__";

/**
 * 解析正在起草的批注锚点。复用三级重定位引擎，保证草稿期间若正文发生
 * 编辑仍能跟随原文；失锚时不渲染高亮。
 */
function resolveDraftRanges(
  doc: ProseMirrorNode,
  anchor: AnnotationAnchor | null,
): readonly AnnotationHighlightRange[] {
  if (!anchor) return [];
  const resolved = resolveAnnotationAnchors(doc, [
    { threadId: ANNOTATION_DRAFT_THREAD_ID, status: "open", anchor },
  ]);
  const item = resolved[0];
  return item?.resolvedState === "anchored" ? item.ranges : [];
}

/** 构造用于比较重定位结果的稳定签名，避免无变化时重复通知宿主。 */
export function resolvedAnnotationSignature(
  resolved: readonly ResolvedAnnotationAnchor[],
): string {
  return resolved
    .map(
      (item) =>
        `${item.threadId}:${item.status}:${item.resolvedState}:${item.tier}:${item.documentOrder}:${item.ranges
          .map((r) => `${r.blockId}@${r.from}-${r.to}`)
          .join(",")}`,
    )
    .join("|");
}

export const annotationHighlightPlugin = (
  options: AnnotationHighlightPluginOptions = {},
) =>
  new Plugin<AnnotationHighlightPluginState>({
    key: annotationHighlightKey,
    state: {
      init: (): AnnotationHighlightPluginState => ({
        threads: [],
        activeThreadId: null,
        focusedResolvedThreadId: null,
        pulseThreadId: null,
        draftPulse: false,
        resolved: [],
        draftAnchor: null,
        draftRanges: [],
        deletedTextThreadIds: [],
        draftTextDeleted: false,
      }),
      apply(tr, value): AnnotationHighlightPluginState {
        const meta = tr.getMeta(annotationHighlightKey) as
          AnnotationHighlightMeta | undefined;
        const resetLiveAnchors = Boolean(meta?.resetLiveAnchors);
        if (meta !== undefined) {
          const threads = meta.threads ?? value.threads;
          const activeThreadId =
            meta.activeThreadId !== undefined
              ? meta.activeThreadId
              : value.activeThreadId;
          const focusedResolvedThreadId =
            meta.focusedResolvedThreadId !== undefined
              ? meta.focusedResolvedThreadId
              : value.focusedResolvedThreadId;
          const pulseThreadId =
            meta.pulseThreadId !== undefined
              ? meta.pulseThreadId
              : value.pulseThreadId;
          const draftPulse =
            meta.draftPulse !== undefined ? meta.draftPulse : value.draftPulse;
          const draftAnchor =
            meta.draftAnchor !== undefined
              ? meta.draftAnchor
              : value.draftAnchor;

          let resolved = value.resolved;
          let deletedTextThreadIds: string[] = [];
          if (meta.threads !== undefined || tr.docChanged || resetLiveAnchors) {
            const next = resolveWithLivePreservation(
              tr,
              threads,
              value.resolved,
              {
                docChanged: tr.docChanged,
                resetLiveAnchors,
              },
            );
            resolved = next.resolved;
            deletedTextThreadIds = next.deletedTextThreadIds;
          }

          let draftRanges = value.draftRanges;
          let draftTextDeleted = false;
          const sameDraftAnchor = Boolean(
            draftAnchor &&
            value.draftAnchor &&
            anchorsEqual(draftAnchor, value.draftAnchor),
          );
          if (!draftAnchor) {
            draftRanges = [];
          } else if (resetLiveAnchors || !sameDraftAnchor) {
            draftRanges = resolveDraftRanges(tr.doc, draftAnchor);
          } else if (tr.docChanged) {
            if (
              draftAnchor.kind === "text_range" &&
              value.draftRanges.length > 0
            ) {
              const mapped = mapTextRangesThroughTransaction(
                tr,
                value.draftRanges,
              );
              draftRanges = mapped;
              if (mapped.length === 0 && tr.getMeta("addToHistory") !== false) {
                draftTextDeleted = true;
              }
            } else {
              draftRanges = resolveDraftRanges(tr.doc, draftAnchor);
            }
          }

          return {
            threads,
            activeThreadId,
            focusedResolvedThreadId,
            pulseThreadId,
            draftPulse: draftAnchor ? draftPulse : false,
            resolved,
            draftAnchor,
            draftRanges,
            deletedTextThreadIds,
            draftTextDeleted,
          };
        }
        if (tr.docChanged) {
          const next = resolveWithLivePreservation(
            tr,
            value.threads,
            value.resolved,
            {
              docChanged: true,
              resetLiveAnchors: false,
            },
          );
          let draftRanges: readonly AnnotationHighlightRange[] = [];
          let draftTextDeleted = false;
          if (value.draftAnchor) {
            if (
              value.draftAnchor.kind === "text_range" &&
              value.draftRanges.length > 0
            ) {
              draftRanges = mapTextRangesThroughTransaction(
                tr,
                value.draftRanges,
              );
              if (
                draftRanges.length === 0 &&
                tr.getMeta("addToHistory") !== false
              ) {
                draftTextDeleted = true;
              }
            } else {
              draftRanges = resolveDraftRanges(tr.doc, value.draftAnchor);
            }
          }
          return {
            ...value,
            resolved: next.resolved,
            draftRanges,
            deletedTextThreadIds: next.deletedTextThreadIds,
            draftTextDeleted,
          };
        }
        if (value.deletedTextThreadIds.length > 0 || value.draftTextDeleted) {
          return {
            ...value,
            deletedTextThreadIds: [],
            draftTextDeleted: false,
          };
        }
        return value;
      },
    },
    props: {
      decorations: annotationHighlightDecorations,
      handleDOMEvents: {
        click(view: EditorView, event: MouseEvent) {
          if (!options.onSelectThreads) return false;
          const target = event.target as HTMLElement | null;
          if (!target) return false;
          if (
            target.closest(
              "button, a, input, select, textarea, .kdoc-code-bar, .kdoc-snippet-actions, .kdoc-link-popover, .kdoc-tabs-bar, .kdoc-details-summary",
            )
          ) {
            return false;
          }
          const sel = view.state.selection;
          if (!sel.empty && !(sel instanceof NodeSelection)) {
            return false;
          }

          let hits = extractAnnotationHitsFromElement(view.state, target);
          if (hits.length === 0) {
            const coords = view.posAtCoords({
              left: event.clientX,
              top: event.clientY,
            });
            if (coords) {
              hits = findAnnotationHitsAtPos(view.state, coords.pos);
            }
          }
          if (hits.length === 0) return false;

          const hitEl = target.closest<HTMLElement>(
            "[data-annotation-thread-ids]",
          );
          const domRect = hitEl?.getBoundingClientRect();
          options.onSelectThreads(hits, {
            clientX: event.clientX,
            clientY: event.clientY,
            ...(domRect
              ? {
                  rect: {
                    top: domRect.top,
                    left: domRect.left,
                    bottom: domRect.bottom,
                    right: domRect.right,
                  },
                }
              : {}),
          });
          return false;
        },
      },
    },
  });

/** 根据当前 PluginState 生成纯视图层 DecorationSet。 */
export function annotationHighlightDecorations(
  state: EditorState,
): DecorationSet {
  const pluginState = annotationHighlightKey.getState(state);
  if (!pluginState) return DecorationSet.empty;

  const visible = pluginState.resolved.filter((item) =>
    isThreadVisible(item, pluginState),
  );
  const draftVisible = Boolean(
    pluginState.draftAnchor && pluginState.draftRanges.length > 0,
  );
  if (visible.length === 0 && !draftVisible) return DecorationSet.empty;

  const docSize = state.doc.content.size;
  const decorations: Decoration[] = [];

  // 1. 整块批注：按 (from, to) 聚合，防止同块多批注叠加重复 Decoration.node。
  const blockGroups = new Map<
    string,
    { from: number; to: number; items: ResolvedAnnotationAnchor[] }
  >();
  // 2. 划词批注：按 blockId 分组做扫描线切分，确保每个 Decoration.inline 严格落在单文本块内且正确标注重叠计数。
  const rangesByBlock = new Map<
    string,
    Array<{ from: number; to: number; item: ResolvedAnnotationAnchor }>
  >();

  for (const item of visible) {
    for (const range of item.ranges) {
      const from = Math.max(0, Math.min(docSize, range.from));
      const to = Math.max(from, Math.min(docSize, range.to));
      if (to <= from) continue;
      if (range.kind === "block") {
        const key = `${from}:${to}`;
        const existing = blockGroups.get(key);
        if (existing) {
          existing.items.push(item);
        } else {
          blockGroups.set(key, { from, to, items: [item] });
        }
      } else {
        const list = rangesByBlock.get(range.blockId);
        if (list) {
          list.push({ from, to, item });
        } else {
          rangesByBlock.set(range.blockId, [{ from, to, item }]);
        }
      }
    }
  }

  for (const group of blockGroups.values()) {
    const node = state.doc.nodeAt(group.from);
    if (!node || group.from + node.nodeSize !== group.to) continue;
    const isActive = group.items.some(
      (item) => item.threadId === pluginState.activeThreadId,
    );
    const isPulsing = group.items.some(
      (item) => item.threadId === pluginState.pulseThreadId,
    );
    const hasOpen = group.items.some((item) => item.status === "open");
    const classes = ["kdoc-annotation-block"];
    if (group.items.length > 1) classes.push("kdoc-annotation-overlap");
    if (!hasOpen) classes.push("kdoc-annotation-resolved");
    if (isActive) classes.push("kdoc-annotation-active");
    if (isPulsing) classes.push("kdoc-annotation-pulse");
    decorations.push(
      Decoration.node(group.from, group.to, {
        class: classes.join(" "),
        "data-annotation-thread-ids": group.items
          .map((item) => item.threadId)
          .join(","),
        "data-annotation-count": String(group.items.length),
        ...(isActive ? { "data-annotation-active": "true" } : {}),
      }),
    );
  }

  for (const entries of rangesByBlock.values()) {
    const pointsSet = new Set<number>();
    for (const entry of entries) {
      pointsSet.add(entry.from);
      pointsSet.add(entry.to);
    }
    const points = Array.from(pointsSet).sort((a, b) => a - b);
    for (let i = 0; i + 1 < points.length; i += 1) {
      const segFrom = points[i];
      const segTo = points[i + 1];
      if (segTo <= segFrom) continue;
      const covering = entries
        .filter((entry) => entry.from <= segFrom && entry.to >= segTo)
        .map((entry) => entry.item);
      if (covering.length === 0) continue;

      const isActive = covering.some(
        (item) => item.threadId === pluginState.activeThreadId,
      );
      const isPulsing = covering.some(
        (item) => item.threadId === pluginState.pulseThreadId,
      );
      const hasOpen = covering.some((item) => item.status === "open");
      const classes = ["kdoc-annotation-range"];
      if (covering.length > 1) classes.push("kdoc-annotation-overlap");
      if (!hasOpen) classes.push("kdoc-annotation-resolved");
      if (isActive) classes.push("kdoc-annotation-active");
      if (isPulsing) classes.push("kdoc-annotation-pulse");

      decorations.push(
        Decoration.inline(segFrom, segTo, {
          class: classes.join(" "),
          "data-annotation-thread-ids": covering
            .map((item) => item.threadId)
            .join(","),
          "data-annotation-count": String(covering.length),
          ...(isActive ? { "data-annotation-active": "true" } : {}),
        }),
      );
    }
  }

  // 3. 正在起草的批注锚点：与正式线程高亮分开渲染，使用独立样式与标记，
  // 保证在气泡点击、焦点移入侧栏后选区视觉不丢失。
  if (draftVisible) {
    const draftPulseClass = pluginState.draftPulse
      ? " kdoc-annotation-pulse"
      : "";
    for (const range of pluginState.draftRanges) {
      const from = Math.max(0, Math.min(docSize, range.from));
      const to = Math.max(from, Math.min(docSize, range.to));
      if (to <= from) continue;
      if (range.kind === "block") {
        const node = state.doc.nodeAt(from);
        if (!node || from + node.nodeSize !== to) continue;
        decorations.push(
          Decoration.node(from, to, {
            class: `kdoc-annotation-block kdoc-annotation-draft${draftPulseClass}`,
            "data-annotation-draft": "true",
          }),
        );
      } else {
        decorations.push(
          Decoration.inline(from, to, {
            class: `kdoc-annotation-range kdoc-annotation-draft${draftPulseClass}`,
            "data-annotation-draft": "true",
          }),
        );
      }
    }
  }

  return decorations.length > 0
    ? DecorationSet.create(state.doc, decorations)
    : DecorationSet.empty;
}

/** 读取当前编辑器批注插件状态。 */
export function getAnnotationHighlightState(
  state: EditorState,
): AnnotationHighlightPluginState | undefined {
  return annotationHighlightKey.getState(state);
}

/** 根据 ProseMirror 文档坐标查找命中的可见批注线程列表（支持重叠选区返回多条候选）。 */
export function findAnnotationHitsAtPos(
  state: EditorState,
  pos: number,
): AnnotationClickHit[] {
  const pluginState = annotationHighlightKey.getState(state);
  if (!pluginState) return [];
  const visible = pluginState.resolved.filter((item) =>
    isThreadVisible(item, pluginState),
  );
  const strictMatches = visible.filter((item) =>
    item.ranges.some((range) => pos >= range.from && pos < range.to),
  );
  if (strictMatches.length > 0) {
    return strictMatches.map(toClickHit);
  }
  const inclusiveMatches = visible.filter((item) =>
    item.ranges.some((range) => pos >= range.from && pos <= range.to),
  );
  return inclusiveMatches.map(toClickHit);
}

/** 从被点击的高亮 DOM 元素提取命中的批注线程（保持正文文档序）。 */
export function extractAnnotationHitsFromElement(
  state: EditorState,
  target: EventTarget | null,
): AnnotationClickHit[] {
  if (!(target instanceof HTMLElement)) return [];
  const pluginState = annotationHighlightKey.getState(state);
  if (!pluginState) return [];
  const el = target.closest<HTMLElement>("[data-annotation-thread-ids]");
  if (!el) return [];
  const rawIds = el.getAttribute("data-annotation-thread-ids") ?? "";
  const idSet = new Set(
    rawIds
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
  if (idSet.size === 0) return [];
  return pluginState.resolved
    .filter(
      (item) => idSet.has(item.threadId) && isThreadVisible(item, pluginState),
    )
    .map(toClickHit);
}

/**
 * 同步更新批注高亮状态（显式 `addToHistory: false`），确保零 KDoc 写入、
 * 零撤销栈污染、零 `onUpdate` 脏标志。
 */
export function setAnnotationHighlightState(
  editor: Editor | null | undefined,
  meta: AnnotationHighlightMeta,
): readonly ResolvedAnnotationAnchor[] {
  if (!editor || editor.isDestroyed || !editor.view) return [];
  const tr = editor.view.state.tr
    .setMeta(annotationHighlightKey, meta)
    .setMeta("addToHistory", false);
  editor.view.dispatch(tr);
  return annotationHighlightKey.getState(editor.view.state)?.resolved ?? [];
}

function findDomElementForThread(
  view: EditorView,
  resolved: ResolvedAnnotationAnchor,
): HTMLElement | null {
  const candidates = view.dom.querySelectorAll<HTMLElement>(
    "[data-annotation-thread-ids]",
  );
  for (const el of candidates) {
    const raw = el.getAttribute("data-annotation-thread-ids") ?? "";
    if (raw.split(",").includes(resolved.threadId)) {
      return el;
    }
  }

  const firstRange = resolved.ranges[0];
  if (!firstRange) return null;
  if (firstRange.kind === "block") {
    const dom = view.nodeDOM(firstRange.from);
    if (dom instanceof HTMLElement) return dom;
  }
  try {
    const domAt = view.domAtPos(
      Math.min(firstRange.from + 1, view.state.doc.content.size),
    );
    const el =
      domAt.node instanceof HTMLElement ? domAt.node : domAt.node.parentElement;
    if (el) return el;
  } catch {
    // ignore invalid position during async unmount
  }
  return null;
}

function findDomElementForDraft(
  view: EditorView,
  draftRanges: readonly AnnotationHighlightRange[],
): HTMLElement | null {
  const draftEl = view.dom.querySelector<HTMLElement>(
    '[data-annotation-draft="true"]',
  );
  if (draftEl) return draftEl;

  const firstRange = draftRanges[0];
  if (!firstRange) return null;
  if (firstRange.kind === "block") {
    const dom = view.nodeDOM(firstRange.from);
    if (dom instanceof HTMLElement) return dom;
  }
  try {
    const domAt = view.domAtPos(
      Math.min(firstRange.from + 1, view.state.doc.content.size),
    );
    const el =
      domAt.node instanceof HTMLElement ? domAt.node : domAt.node.parentElement;
    if (el) return el;
  } catch {
    // ignore invalid position during async unmount
  }
  return null;
}

/**
 * 滚动至正在起草的批注正文锚点并触发可选脉冲高亮（不进撤销历史）。
 */
export function scrollToDraftAnnotationInEditor(
  editor: Editor | null | undefined,
  options: { pulse?: boolean; pulseTimerRef?: { current: number } } = {},
): boolean {
  if (!editor || editor.isDestroyed || !editor.view) return false;
  const pluginState = annotationHighlightKey.getState(editor.view.state);
  if (!pluginState?.draftAnchor || pluginState.draftRanges.length === 0) {
    return false;
  }

  if (options.pulse !== false) {
    if (options.pulseTimerRef?.current) {
      window.clearTimeout(options.pulseTimerRef.current);
      options.pulseTimerRef.current = 0;
    }
    setAnnotationHighlightState(editor, {
      draftPulse: true,
      pulseThreadId: null,
    });
    if (options.pulseTimerRef) {
      options.pulseTimerRef.current = window.setTimeout(() => {
        if (!editor.isDestroyed) {
          setAnnotationHighlightState(editor, { draftPulse: false });
        }
        if (options.pulseTimerRef) options.pulseTimerRef.current = 0;
      }, 1800);
    }
  }

  const el = findDomElementForDraft(editor.view, pluginState.draftRanges);
  if (!el) return false;
  revealTabSection(el);
  el.scrollIntoView?.({ block: "center" });
  return true;
}

/**
 * 滚动至指定批注的正文锚点并触发可选脉冲高亮（不进撤销历史）。
 * 若目标落在折叠页签内，自动切开对应页签。
 */
export function scrollToAnnotationInEditor(
  editor: Editor | null | undefined,
  threadId: string,
  options: { pulse?: boolean; pulseTimerRef?: { current: number } } = {},
): boolean {
  if (!editor || editor.isDestroyed || !editor.view || !threadId) return false;
  const pluginState = annotationHighlightKey.getState(editor.view.state);
  const item = pluginState?.resolved.find(
    (entry) =>
      entry.threadId === threadId && entry.resolvedState === "anchored",
  );
  if (!item || item.ranges.length === 0) return false;

  if (options.pulse !== false) {
    if (options.pulseTimerRef?.current) {
      window.clearTimeout(options.pulseTimerRef.current);
      options.pulseTimerRef.current = 0;
    }
    setAnnotationHighlightState(editor, {
      pulseThreadId: threadId,
      draftPulse: false,
    });
    if (options.pulseTimerRef) {
      options.pulseTimerRef.current = window.setTimeout(() => {
        if (!editor.isDestroyed) {
          setAnnotationHighlightState(editor, { pulseThreadId: null });
        }
        if (options.pulseTimerRef) options.pulseTimerRef.current = 0;
      }, 1800);
    }
  }

  const el = findDomElementForThread(editor.view, item);
  if (!el) return false;
  revealTabSection(el);
  el.scrollIntoView?.({ block: "center" });
  return true;
}
