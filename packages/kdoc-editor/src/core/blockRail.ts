// 块轨几何：悬浮手柄、插入/块菜单、上下文工具栏与选区气泡共用同一套坐标。
// 所有数字都相对编辑器舞台（原 `.editor-page`）盒模型，不插入文档流。
import type { Editor } from "@tiptap/core";

export interface BlockBox {
  pos: number;
  id: string | null;
  top: number;
  left: number;
  width: number;
  height: number;
  /** Offset from the block top to the centre of its first line box. */
  line: number;
}

export const HANDLE_SIZE = 24;
/** Horizontal distance from a block's left edge back to the handle's left edge. */
export const HANDLE_OFFSET = 48;

export function measureBlock(
  editor: Editor,
  page: HTMLElement,
  pos: number,
): BlockBox | null {
  const node = editor.state.doc.nodeAt(pos);
  const dom = editor.view.nodeDOM(pos);
  // The Tiptap React binding may create the view before EditorContent mounts
  // it; rect reads on an unattached DOM are all zeros and would park the
  // floating layer off-screen, so never measure until it is connected.
  if (
    !node ||
    !(dom instanceof HTMLElement) ||
    !editor.view.dom.isConnected ||
    !page.isConnected
  )
    return null;
  const pageRect = page.getBoundingClientRect();
  const rect = dom.getBoundingClientRect();
  // Lists and tables carry their first line inside a descendant box; measure
  // that one so the handle lines up with the text, not the container border.
  const probe = dom.matches("table, ul, ol")
    ? (dom.querySelector("td, th, li") ?? dom)
    : dom;
  const probeRect = probe.getBoundingClientRect();
  const style = getComputedStyle(probe);
  const lineHeight = parseFloat(style.lineHeight);
  const inset =
    (parseFloat(style.paddingTop) || 0) +
    (parseFloat(style.borderTopWidth) || 0);
  const line = Number.isFinite(lineHeight)
    ? Math.min(lineHeight, probeRect.height)
    : probeRect.height;
  return {
    pos,
    id: node.attrs.id ?? null,
    top: rect.top - pageRect.top,
    left: rect.left - pageRect.left,
    width: rect.width,
    height: rect.height,
    line: probeRect.top - rect.top + inset + line / 2,
  };
}

export function sameBlock(a: BlockBox | null, b: BlockBox | null) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.pos === b.pos &&
      a.id === b.id &&
      a.top === b.top &&
      a.left === b.left &&
      a.width === b.width &&
      a.height === b.height &&
      a.line === b.line)
  );
}

/** Top-level block nearest to a viewport Y, or null when outside the body. */
export function blockPosAtY(editor: Editor, clientY: number): number | null {
  let bestPos: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  editor.state.doc.forEach((_node, offset) => {
    const dom = editor.view.nodeDOM(offset);
    if (!(dom instanceof HTMLElement)) return;
    const rect = dom.getBoundingClientRect();
    const distance =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestPos = offset;
    }
  });
  return bestDistance <= 24 ? bestPos : null;
}
