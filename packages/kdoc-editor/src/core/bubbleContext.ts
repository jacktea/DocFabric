// 上下文气泡分发纯逻辑。渲染与单测共用同一判定：
// - CellSelection（整格/整行/整列）→ 表格菜单（合并拆分、单元格背景/边框、
//   删行列等结构操作）；
// - image / attachment 的 NodeSelection → 各自菜单；
// - 其余文本选区 → 普通文本格式气泡。
//
// 表格单元格内的文本选区与正文划词一致，不再弹出单元格级工具条：表格结构
// 操作只在用户真正选择单元格时出现，避免划词时被合并/边框/删行按钮打断。
// 分发函数保持纯逻辑（输入 Selection），React 侧只消费结果，避免 DOM 才能
// 验证的分叉。
import { NodeSelection, type Selection } from "@tiptap/pm/state";
import { isCellSelection } from "./tableCommands.ts";

export type BubbleContext =
  "text" | "table" | "image" | "mermaid" | "attachment" | "annotation";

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
  if (selection instanceof NodeSelection) {
    if (selection.node.type.name === "image")
      return withAnnotate({ context: "image", inlineMarks: false });
    if (selection.node.type.name === "mermaidBlock")
      return withAnnotate({ context: "mermaid", inlineMarks: false });
    if (selection.node.type.name === "attachment")
      return withAnnotate({ context: "attachment", inlineMarks: false });
  }
  return withAnnotate({ context: "text", inlineMarks: true });
}
