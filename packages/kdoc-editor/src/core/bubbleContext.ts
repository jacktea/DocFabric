// 上下文气泡分发纯逻辑（P2-T032 / P2-E07 自审 F4）。渲染与单测共用同一
// 判定：CellSelection 或表格内选区 → 表格菜单；image/attachment 的
// NodeSelection → 各自菜单；其余文本选区 → 文本格式。
//
// F4 的修正点：表格上下文不再"独占"气泡——表格内**文本**选区（非
// CellSelection）时行内格式组与表格操作并列渲染；CellSelection/原子块
// 选区只给对应菜单。分发函数保持纯逻辑（输入 Selection），React 侧只消费
// 结果，避免 DOM 才能验证的分叉。
import { NodeSelection, TextSelection, type Selection } from "@tiptap/pm/state";
import { isCellSelection } from "./tableCommands.ts";

export type BubbleContext =
  "text" | "table" | "image" | "attachment" | "annotation";

export interface BubbleViewOptions {
  /** 是否处于可编辑状态（默认 true）。只读/Viewer 态若允许批注则仅渲染轻量「批注」气泡。 */
  editable?: boolean;
  /** 宿主是否开启批注发起能力（如传入 onRequestCreateAnnotation）。 */
  canAnnotate?: boolean;
}

export interface BubbleView {
  context: BubbleContext;
  /** 是否并列渲染行内格式组（B/I/U/S/code/highlight + 链接）。 */
  inlineMarks: boolean;
  /** 是否在气泡内展示「批注」动作按钮（仅启用批注时返回）。 */
  canAnnotate?: boolean;
  /** 只读/Viewer 模式下仅展示「批注」单一按钮，不渲染格式与编辑操作。 */
  annotationOnly?: boolean;
}

export function bubbleView(
  selection: Selection,
  tableActive: boolean,
  options: BubbleViewOptions = {},
): BubbleView {
  const editable = options.editable ?? true;
  const canAnnotate = options.canAnnotate ?? false;

  if (!editable) {
    if (canAnnotate && !selection.empty) {
      return {
        context: "annotation",
        inlineMarks: false,
        canAnnotate: true,
        annotationOnly: true,
      };
    }
    return {
      context: "text",
      inlineMarks: false,
    };
  }

  const withAnnotate = (base: BubbleView): BubbleView =>
    canAnnotate ? { ...base, canAnnotate: true } : base;

  if (isCellSelection(selection))
    return withAnnotate({ context: "table", inlineMarks: false });
  if (tableActive && !selection.empty)
    return withAnnotate({
      context: "table",
      inlineMarks: selection instanceof TextSelection,
    });
  if (selection instanceof NodeSelection) {
    if (selection.node.type.name === "image")
      return withAnnotate({ context: "image", inlineMarks: false });
    if (selection.node.type.name === "attachment")
      return withAnnotate({ context: "attachment", inlineMarks: false });
  }
  return withAnnotate({ context: "text", inlineMarks: true });
}
