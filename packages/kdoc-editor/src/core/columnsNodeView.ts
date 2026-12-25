import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView, NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import {
  isBlockEditableInView,
  subscribeBlockPermissionSync,
} from "./blockPermission.ts";
import {
  computePairDragWidths,
  normalizeColumnGap,
  readColumnsWidths,
  resolvedColumnPercentages,
} from "./columnsCommands.ts";

export interface ColumnsNodeViewProps {
  node: ProseMirrorNode;
  view: EditorView;
  getPos: () => number | undefined;
}

/**
 * 分栏容器块 NodeView：
 * - 外层 `this.dom`（`.kdoc-columns-wrap`）托管 CSS 变量 `--kdoc-cols-template` 与
 *   `--kdoc-cols-gap` 以及相邻栏分隔线调宽手柄，绝不修改 PM 管理的 `this.contentDOM` 属性。
 * - 拖动分隔线实时更新 CSS 变量预览，松手后在单事务内把整型百分比 `10..90` 写回相邻两栏。
 */
export class ColumnsNodeView implements NodeView {
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLElement;
  private readonly resizersLayer: HTMLElement;
  private resizerHandles: HTMLElement[] = [];
  private node: ProseMirrorNode;
  private readonly view: EditorView;
  private readonly getPos: () => number | undefined;
  private isDragging = false;
  private activeCleanup: (() => void) | null = null;
  private readonly unsubscribePerm: () => void;

  constructor({ node, view, getPos }: ColumnsNodeViewProps) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;

    const wrap = document.createElement("div");
    wrap.className = "kdoc-columns-wrap";
    if (node.attrs?.id) {
      wrap.setAttribute("id", String(node.attrs.id));
      wrap.setAttribute("data-block-id", String(node.attrs.id));
    }

    const grid = document.createElement("div");
    grid.className = "kdoc-columns";

    const resizers = document.createElement("div");
    resizers.className = "kdoc-columns-resizers";
    resizers.contentEditable = "false";
    resizers.setAttribute("aria-hidden", "true");

    wrap.append(grid, resizers);
    this.dom = wrap;
    this.contentDOM = grid;
    this.resizersLayer = resizers;

    this.syncLayoutFromNode(node);
    this.unsubscribePerm = subscribeBlockPermissionSync(this.view, () => {
      this.dom.toggleAttribute(
        "data-columns-editable",
        isBlockEditableInView(this.view, this.getPos),
      );
    });
  }

  private applyVisualLayout(
    widths: readonly (number | null)[],
    gap: number,
  ): void {
    const count = widths.length;
    const template = widths
      .map((w) =>
        typeof w === "number" ? `minmax(0, ${w}fr)` : "minmax(0, 1fr)",
      )
      .join(" ");

    this.dom.setAttribute("data-columns-count", String(count));
    this.dom.setAttribute("data-columns-gap", String(gap));
    this.dom.style.setProperty(
      "--kdoc-cols-template",
      template || "repeat(2, minmax(0, 1fr))",
    );
    this.dom.style.setProperty("--kdoc-cols-gap", `${gap}px`);

    const dividerCount = Math.max(0, count - 1);
    if (this.resizerHandles.length !== dividerCount) {
      this.resizersLayer.textContent = "";
      this.resizerHandles = [];
      for (let i = 0; i < dividerCount; i += 1) {
        const handle = document.createElement("div");
        handle.className = "kdoc-columns-resizer";
        handle.setAttribute("role", "separator");
        handle.setAttribute("aria-orientation", "vertical");
        handle.setAttribute(
          "aria-label",
          `调整第 ${i + 1} 与第 ${i + 2} 栏宽度`,
        );
        handle.setAttribute("data-divider-index", String(i));
        const bar = document.createElement("span");
        bar.className = "kdoc-columns-resizer-bar";
        handle.appendChild(bar);
        handle.addEventListener("pointerdown", (event) => {
          this.handlePointerDown(i, event);
        });
        this.resizersLayer.appendChild(handle);
        this.resizerHandles.push(handle);
      }
    }

    const effectiveWeights = resolvedColumnPercentages(widths);
    const total = effectiveWeights.reduce((acc, w) => acc + w, 0) || 100;
    let cumulative = 0;
    for (let i = 0; i < this.resizerHandles.length; i += 1) {
      cumulative += effectiveWeights[i];
      const frac = cumulative / total;
      const gapOffsetFactor = (i + 0.5 - frac * (count - 1)).toFixed(4);
      const handle = this.resizerHandles[i];
      handle.style.left = `calc(${(frac * 100).toFixed(4)}% + ${gapOffsetFactor} * var(--kdoc-cols-gap, ${gap}px))`;
      handle.setAttribute(
        "aria-valuenow",
        String(Math.round(effectiveWeights[i])),
      );
    }
  }

  private syncLayoutFromNode(node: ProseMirrorNode): void {
    const gap = normalizeColumnGap(node.attrs?.gap);
    const widths = readColumnsWidths(node);
    this.dom.toggleAttribute(
      "data-columns-editable",
      isBlockEditableInView(this.view, this.getPos),
    );
    this.applyVisualLayout(widths, gap);
  }

  private handlePointerDown(dividerIndex: number, event: PointerEvent): void {
    if (!isBlockEditableInView(this.view, this.getPos)) return;
    if (typeof event.button === "number" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    this.activeCleanup?.();

    const startNode = this.node;
    const count = startNode.childCount;
    if (dividerIndex < 0 || dividerIndex >= count - 1) return;

    const gap = normalizeColumnGap(startNode.attrs?.gap);
    const baseWidths = resolvedColumnPercentages(readColumnsWidths(startNode));
    const rect = this.dom.getBoundingClientRect();
    const gridRect = this.contentDOM.getBoundingClientRect();
    const rawWidth = gridRect.width > 0 ? gridRect.width : rect.width;
    const trackWidth = Math.max(
      100,
      (rawWidth > 0 ? rawWidth : 600) - Math.max(0, count - 1) * gap,
    );

    const startX = event.clientX;
    let latestWidths = [...baseWidths];
    this.isDragging = true;
    this.dom.classList.add("is-resizing");
    const activeHandle = this.resizerHandles[dividerIndex] ?? null;
    activeHandle?.classList.add("is-active");

    const ownerDoc = this.dom.ownerDocument;
    const ownerWin = ownerDoc.defaultView ?? globalThis;

    const finishDrag = (commit: boolean) => {
      this.activeCleanup?.();
      this.isDragging = false;
      this.dom.classList.remove("is-resizing");
      activeHandle?.classList.remove("is-active");

      if (!commit) {
        this.syncLayoutFromNode(this.node);
        return;
      }

      const columnsPos = this.getPos();
      if (typeof columnsPos !== "number") {
        this.syncLayoutFromNode(this.node);
        return;
      }
      const currentNode = this.view.state.doc.nodeAt(columnsPos);
      if (
        !currentNode ||
        currentNode.type.name !== "columns" ||
        currentNode.childCount !== latestWidths.length
      ) {
        this.syncLayoutFromNode(this.node);
        return;
      }

      const tr = this.view.state.tr;
      let colPos = columnsPos + 1;
      for (let i = 0; i < currentNode.childCount; i += 1) {
        const col = currentNode.child(i);
        const currentWidth =
          typeof col.attrs?.width === "number" ? col.attrs.width : null;
        if (currentWidth !== latestWidths[i]) {
          tr.setNodeMarkup(colPos, undefined, {
            ...col.attrs,
            width: latestWidths[i],
          });
        }
        colPos += col.nodeSize;
      }

      if (tr.docChanged) {
        this.view.dispatch(tr);
      } else {
        this.syncLayoutFromNode(this.node);
      }
    };

    const onPointerMove = (moveEvent: Event) => {
      const pointerEvent = moveEvent as PointerEvent;
      if (typeof pointerEvent.clientX !== "number") return;
      const deltaPercent = Math.round(
        ((pointerEvent.clientX - startX) / trackWidth) * 100,
      );
      latestWidths = computePairDragWidths(
        baseWidths,
        dividerIndex,
        deltaPercent,
      );
      this.applyVisualLayout(latestWidths, gap);
    };

    const onPointerUp = () => finishDrag(true);
    const onPointerCancel = () => finishDrag(false);
    const onKeyDown = (keyEvent: Event) => {
      const keyboard = keyEvent as KeyboardEvent;
      if (keyboard.key === "Escape") {
        keyboard.preventDefault();
        finishDrag(false);
      }
    };

    ownerWin.addEventListener("pointermove", onPointerMove);
    ownerWin.addEventListener("pointerup", onPointerUp);
    ownerWin.addEventListener("pointercancel", onPointerCancel);
    ownerWin.addEventListener("keydown", onKeyDown, true);

    this.activeCleanup = () => {
      ownerWin.removeEventListener("pointermove", onPointerMove);
      ownerWin.removeEventListener("pointerup", onPointerUp);
      ownerWin.removeEventListener("pointercancel", onPointerCancel);
      ownerWin.removeEventListener("keydown", onKeyDown, true);
      this.activeCleanup = null;
    };
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "columns") return false;
    this.node = node;
    if (node.attrs?.id) {
      this.dom.setAttribute("id", String(node.attrs.id));
      this.dom.setAttribute("data-block-id", String(node.attrs.id));
    }
    if (!this.isDragging) {
      this.syncLayoutFromNode(node);
    }
    return true;
  }

  stopEvent(event: Event): boolean {
    return (
      event.target instanceof Node && this.resizersLayer.contains(event.target)
    );
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    if (mutation.target === this.dom && mutation.type === "attributes") {
      return true;
    }
    if (
      mutation.target === this.resizersLayer ||
      this.resizersLayer.contains(mutation.target)
    ) {
      return true;
    }
    return false;
  }

  destroy(): void {
    this.unsubscribePerm();
    this.activeCleanup?.();
  }
}
