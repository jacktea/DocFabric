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

export type BubbleContext = "text" | "table" | "image" | "attachment";

export interface BubbleView {
  context: BubbleContext;
  /** 是否并列渲染行内格式组（B/I/U/S/code/highlight + 链接）。 */
  inlineMarks: boolean;
}

export function bubbleView(
  selection: Selection,
  tableActive: boolean,
): BubbleView {
  if (isCellSelection(selection))
    return { context: "table", inlineMarks: false };
  if (tableActive && !selection.empty)
    return {
      context: "table",
      inlineMarks: selection instanceof TextSelection,
    };
  if (selection instanceof NodeSelection) {
    if (selection.node.type.name === "image")
      return { context: "image", inlineMarks: false };
    if (selection.node.type.name === "attachment")
      return { context: "attachment", inlineMarks: false };
  }
  return { context: "text", inlineMarks: true };
}
