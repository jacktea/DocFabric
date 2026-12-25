// 文档无回环热更新、按块保选区与可控高亮滚动（P2-T168）。
// 供 KdocEditorHandle.replaceDocument / replaceKdocDocument / scrollToBlock 共用。

import type { Editor, JSONContent } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import type { KdocImageSourceMode } from "@docfabric/kdoc-renderer";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import { aiLiveStreamKey, parseKdocPreviewToNodes } from "./aiAuthoring.ts";
import { annotationHighlightKey } from "./annotationHighlight.ts";
import { BLOCK_PERMISSION_BYPASS_META } from "./blockPermission.ts";
import { newBlockId } from "./extensions.ts";
import { kdocNodesToTiptapDoc } from "./valueCodec.ts";

export interface ReplaceDocumentOptions {
  /** 尽量按 (blockId, textOffset, scrollTop) 保持当前光标与滚动位置（WebDAV 热更新传 true）。 */
  preserveSelection?: boolean;
  /** 是否压入 ProseMirror Undo 历史栈（Agent apply 传 true；初次加载或同步覆盖传 false）。默认值 true。 */
  addToHistory?: boolean;
  /** 是否触发 onChange / onValueChange / onKdocChange / onHtmlChange（远端同步传 false 防保存回环）。默认值 true。 */
  emitUpdate?: boolean;
}

export interface ScrollToBlockOptions {
  /** 块高亮持续时间（ms）；默认 2600ms，传 <= 0 时仅滚动不高亮。 */
  highlightMs?: number;
}

export interface BlockSelectionAnchor {
  blockId: string | null;
  topLevelIndex: number;
  textOffset: number;
  headBlockId?: string | null;
  headTopLevelIndex?: number;
  headTextOffset?: number;
  isEmpty: boolean;
}

const KDOC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function findAnchorBlockForPos(
  doc: ProseMirrorNode,
  pos: number,
): { blockId: string | null; topLevelIndex: number; textOffset: number } {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(clamped);
  const topLevelIndex = $pos.depth >= 1 ? $pos.index(0) : 0;

  for (let d = $pos.depth; d >= 1; d -= 1) {
    const node = $pos.node(d);
    const id = node.attrs?.id;
    if (typeof id === "string" && id.length > 0) {
      const blockStart = $pos.start(d);
      const textOffset = doc.textBetween(
        blockStart,
        clamped,
        "\n",
        "\ufffc",
      ).length;
      return { blockId: id, topLevelIndex, textOffset };
    }
  }

  const blockStart = $pos.depth >= 1 ? $pos.start(1) : 0;
  return {
    blockId: null,
    topLevelIndex,
    textOffset: doc.textBetween(blockStart, clamped, "\n", "\ufffc").length,
  };
}

/**
 * 捕获当前选区的按块锚点（优先使用稳定 `blockId`，并记录块内文本字符偏移量）。
 */
export function captureBlockSelectionAnchor(
  state: EditorState,
): BlockSelectionAnchor {
  const { selection, doc } = state;
  const anchor = findAnchorBlockForPos(doc, selection.anchor);
  if (selection.empty) {
    return { ...anchor, isEmpty: true };
  }
  const head = findAnchorBlockForPos(doc, selection.head);
  return {
    ...anchor,
    headBlockId: head.blockId,
    headTopLevelIndex: head.topLevelIndex,
    headTextOffset: head.textOffset,
    isEmpty: false,
  };
}

function posForTextOffsetInsideNode(
  node: ProseMirrorNode,
  nodeStartContentPos: number,
  targetOffset: number,
): number {
  const clampedTarget = Math.max(0, targetOffset);
  if (node.isTextblock) {
    let remaining = clampedTarget;
    let foundPos = nodeStartContentPos;
    let resolved = false;
    node.forEach((child, offset) => {
      if (resolved) return;
      if (child.isText) {
        const len = child.text?.length ?? 0;
        if (remaining <= len) {
          foundPos = nodeStartContentPos + offset + remaining;
          resolved = true;
          return;
        }
        remaining -= len;
        foundPos = nodeStartContentPos + offset + len;
      } else {
        if (remaining <= 1) {
          foundPos = nodeStartContentPos + offset + remaining;
          resolved = true;
          return;
        }
        remaining -= 1;
        foundPos = nodeStartContentPos + offset + child.nodeSize;
      }
    });
    return resolved
      ? foundPos
      : nodeStartContentPos + Math.min(node.content.size, node.content.size);
  }

  // Container node (e.g. blockquote / callout): descend into child textblocks.
  let remaining = clampedTarget;
  let foundPos = nodeStartContentPos;
  let resolved = false;
  node.descendants((child, relPos) => {
    if (resolved) return false;
    if (child.isText) {
      const len = child.text?.length ?? 0;
      if (remaining <= len) {
        foundPos = nodeStartContentPos + relPos + remaining;
        resolved = true;
        return false;
      }
      remaining -= len;
      foundPos = nodeStartContentPos + relPos + len;
    } else if (child.isInline && child.isLeaf) {
      if (remaining <= 1) {
        foundPos = nodeStartContentPos + relPos + remaining;
        resolved = true;
        return false;
      }
      remaining -= 1;
    }
    return true;
  });
  return Math.max(
    nodeStartContentPos,
    Math.min(foundPos, nodeStartContentPos + node.content.size),
  );
}

/**
 * 在新文档中按 `(blockId, topLevelIndex, textOffset)` 恢复精确 ProseMirror position。
 * 若目标 `blockId` 已被删除，则回退至同索引（clamp 到文档末尾）的顶层块。
 */
export function resolveBlockSelectionPos(
  doc: ProseMirrorNode,
  blockId: string | null,
  topLevelIndex: number,
  textOffset: number,
): number {
  if (doc.childCount === 0) return 0;

  if (blockId) {
    let matched: { node: ProseMirrorNode; pos: number } | null = null;
    doc.descendants((node, pos) => {
      if (matched) return false;
      if (node.attrs?.id === blockId) {
        matched = { node, pos };
        return false;
      }
      return true;
    });
    if (matched) {
      const target = matched as { node: ProseMirrorNode; pos: number };
      if (target.node.isAtom) return target.pos;
      return posForTextOffsetInsideNode(
        target.node,
        target.pos + 1,
        textOffset,
      );
    }
  }

  const fallbackIdx = Math.max(0, Math.min(topLevelIndex, doc.childCount - 1));
  let pos = 0;
  for (let i = 0; i < fallbackIdx; i += 1) {
    pos += doc.child(i).nodeSize;
  }
  const fallbackNode = doc.child(fallbackIdx);
  if (fallbackNode.isAtom) return pos;
  return posForTextOffsetInsideNode(fallbackNode, pos + 1, textOffset);
}

function adaptExternalKdocNodes(
  schema: Schema,
  kdocDoc: unknown,
): ProseMirrorNode[] | null {
  if (
    typeof kdocDoc !== "object" ||
    kdocDoc === null ||
    !Array.isArray((kdocDoc as { content?: unknown }).content)
  ) {
    return null;
  }
  const rawContent = (kdocDoc as { content: unknown[] }).content;
  if (rawContent.length === 0) return null;
  const tiptap = kdocNodesToTiptapDoc(
    rawContent as Parameters<typeof kdocNodesToTiptapDoc>[0],
  );
  const usedIds = new Set<string>();
  const allocId = (preferred?: unknown): string => {
    if (
      typeof preferred === "string" &&
      KDOC_ID_RE.test(preferred) &&
      !usedIds.has(preferred)
    ) {
      usedIds.add(preferred);
      return preferred;
    }
    let next = newBlockId();
    while (usedIds.has(next)) next = newBlockId();
    usedIds.add(next);
    return next;
  };
  const adapt = (node: JSONContent): JSONContent[] => {
    const typeName = node.type ?? "paragraph";
    if (typeName === "text" || typeName === "hardBreak") return [node];
    const nodeType = schema.nodes[typeName];
    if (!nodeType) return [];
    const nextAttrs = { ...(node.attrs ?? {}) } as Record<string, unknown>;
    if (nodeType.isBlock) {
      nextAttrs.id = allocId(nextAttrs.id);
    }
    const children = node.content ? node.content.flatMap(adapt) : undefined;
    return [
      {
        ...node,
        attrs: Object.keys(nextAttrs).length > 0 ? nextAttrs : undefined,
        ...(children !== undefined ? { content: children } : {}),
      },
    ];
  };
  const adapted = (tiptap.content ?? []).flatMap(adapt);
  if (adapted.length === 0) return null;
  try {
    return adapted.map((item) => schema.nodeFromJSON(item));
  } catch {
    return null;
  }
}

export function parseDocumentReplacementNodes(
  schema: Schema,
  nextDoc: unknown,
  imageSourceMode: KdocImageSourceMode = "asset-only",
): ProseMirrorNode[] | null {
  const checked = kdocToTiptap(nextDoc);
  if (checked.ok) {
    return parseKdocPreviewToNodes(schema, nextDoc, new Set<string>(), null);
  }
  if (imageSourceMode === "external-allowed") {
    return adaptExternalKdocNodes(schema, nextDoc);
  }
  return null;
}

export interface ReplaceDocumentContext {
  imageSourceMode?: KdocImageSourceMode;
  withSuppressedUpdate?: (suppress: boolean, run: () => void) => void;
  getScrollContainer?: () => HTMLElement | null;
  onAfterReplace?: () => void;
}

/**
 * 将完整 KDoc 文档原子替换进编辑器：
 * - `addToHistory: true`（默认）时独立成一条 Undo 历史项，支持一次 Cmd/Ctrl+Z 完整回退；
 * - `emitUpdate: false` 时抑制更新回调，防止远端热更新触发保存回环；
 * - `preserveSelection: true` 时按 `(blockId, textOffset, scrollTop)` 尽量恢复选区与滚动位置。
 */
export function replaceKdocDocumentInEditor(
  editor: Editor,
  nextDoc: unknown,
  options: ReplaceDocumentOptions = {},
  context: ReplaceDocumentContext = {},
): boolean {
  if (editor.isDestroyed || !editor.view) return false;
  const nodes = parseDocumentReplacementNodes(
    editor.state.schema,
    nextDoc,
    context.imageSourceMode ?? "asset-only",
  );
  if (!nodes || nodes.length === 0) return false;

  const addToHistory = options.addToHistory ?? true;
  const preserveSelection = options.preserveSelection === true;
  const emitUpdate = options.emitUpdate ?? true;
  const hadFocus = editor.isFocused;

  const scrollContainer = preserveSelection
    ? (context.getScrollContainer?.() ?? null)
    : null;
  const savedScrollTop = scrollContainer?.scrollTop ?? 0;
  const savedScrollLeft = scrollContainer?.scrollLeft ?? 0;
  const savedWinX =
    preserveSelection && typeof window !== "undefined" ? window.scrollX : 0;
  const savedWinY =
    preserveSelection && typeof window !== "undefined" ? window.scrollY : 0;

  const selectionAnchor = preserveSelection
    ? captureBlockSelectionAnchor(editor.state)
    : null;

  const runDispatch = () => {
    if (addToHistory) {
      // Close any open typing group so Cmd+Z undoes this replacement cleanly.
      editor.view.dispatch(closeHistory(editor.state.tr));
    }

    let tr = editor.state.tr
      .replaceWith(0, editor.state.doc.content.size, nodes)
      .setMeta(aiLiveStreamKey, null)
      .setMeta(BLOCK_PERMISSION_BYPASS_META, "host");

    if (addToHistory) {
      tr = closeHistory(tr);
    } else {
      tr = tr
        .setMeta("addToHistory", false)
        .setMeta(annotationHighlightKey, { resetLiveAnchors: true });
    }

    if (selectionAnchor) {
      try {
        const anchorPos = resolveBlockSelectionPos(
          tr.doc,
          selectionAnchor.blockId,
          selectionAnchor.topLevelIndex,
          selectionAnchor.textOffset,
        );
        const clampedAnchor = Math.max(
          0,
          Math.min(anchorPos, tr.doc.content.size),
        );
        if (selectionAnchor.isEmpty) {
          tr.setSelection(TextSelection.near(tr.doc.resolve(clampedAnchor), 1));
        } else {
          const headPos = resolveBlockSelectionPos(
            tr.doc,
            selectionAnchor.headBlockId ?? selectionAnchor.blockId,
            selectionAnchor.headTopLevelIndex ?? selectionAnchor.topLevelIndex,
            selectionAnchor.headTextOffset ?? selectionAnchor.textOffset,
          );
          const clampedHead = Math.max(
            0,
            Math.min(headPos, tr.doc.content.size),
          );
          tr.setSelection(
            TextSelection.create(tr.doc, clampedAnchor, clampedHead),
          );
        }
      } catch {
        tr.setSelection(TextSelection.near(tr.doc.resolve(0), 1));
      }
      editor.view.dispatch(tr);
    } else {
      tr.setSelection(TextSelection.near(tr.doc.resolve(0), 1));
      editor.view.dispatch(tr.scrollIntoView());
    }
  };

  if (context.withSuppressedUpdate) {
    context.withSuppressedUpdate(!emitUpdate, runDispatch);
  } else {
    runDispatch();
  }

  context.onAfterReplace?.();

  if (preserveSelection) {
    const restoreScroll = () => {
      if (scrollContainer) {
        scrollContainer.scrollTop = savedScrollTop;
        scrollContainer.scrollLeft = savedScrollLeft;
      } else if (typeof window !== "undefined") {
        window.scrollTo?.(savedWinX, savedWinY);
      }
    };
    restoreScroll();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        restoreScroll();
      });
    }
    if (hadFocus && !editor.isDestroyed) {
      editor.commands.focus();
    }
  } else if (emitUpdate && !editor.isDestroyed) {
    editor.commands.focus();
  }

  return true;
}
