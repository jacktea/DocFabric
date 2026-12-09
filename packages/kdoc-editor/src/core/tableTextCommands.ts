// 表格内文字类命令（2026-11-05 用户报告的表格问题修复）。
//
// 背景：表格气泡菜单的"文字类型"原先只按 `editor.state.selection.$from`
// 推断当前位置的块。prosemirror-tables 的 CellSelection 里 `$from` 解析在
// 单元格节点边界上（depth 3），`before(1)` 拿到的是整个 table 节点——把它
// "转换"成自身，表现为选了多格后切换标题/正文完全无反应；从左上角菜单
// 打开表格时又会先 selectAllTable（全表 CellSelection），所以设完标题行/
// 列后所有文字类型操作都失效。
//
// 这里把目标块解析抽成纯逻辑：
// - CellSelection：选区覆盖的每个单元格，取其直接子块（单元格内的"顶层
//   块"，与块手柄"转换为"的口径一致）中可转换的那些，全部参与转换。
// - 普通文本选区：光标所在单元格的顶层块；不在表格内时退回文档顶层块。
// 转换沿用 convertBlock（块 ID 稳定性、KDoc 合法性由它保证），所有替换在
// 同一事务里按位置倒序执行（后面的替换不影响前面未处理的位置），undo 一步。
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  convertBlock,
  isConvertibleBlock,
  type BlockConvertTarget,
  type ConvertOptions,
} from "./blockTransform.ts";
import { isCellSelection, selectedCellPositions } from "./tableCommands.ts";

export interface BlockRef {
  pos: number;
  node: ProseMirrorNode;
}

const targetTypeOf = (
  target: BlockConvertTarget,
): { type: string; level?: number } =>
  target.startsWith("heading-")
    ? { type: "heading", level: Number(target.slice("heading-".length)) }
    : { type: target };

/** 目标类型与现状一致时跳过（避免把同类型替换成自身产生空事务）。 */
const alreadyTarget = (node: ProseMirrorNode, target: BlockConvertTarget) => {
  if (node.type.name === "heading" && target === "orderedList") {
    return false;
  }
  const { type, level } = targetTypeOf(target);
  return (
    node.type.name === type &&
    (type !== "heading" || node.attrs.level === level)
  );
};

/** 从 $pos 向上找最近的单元格节点深度；不在表格内返回 -1。 */
const cellDepthOf = ($pos: EditorState["selection"]["$from"]): number => {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const name = $pos.node(depth).type.name;
    if (name === "tableCell" || name === "tableHeader") return depth;
  }
  return -1;
};

/**
 * 本次"文字类型"操作应转换的块。CellSelection 覆盖的每个单元格各取直接
 * 子块；普通选区只取光标所属的块（单元格内为该格顶层块）。
 */
export const convertibleBlocksInSelection = (
  state: EditorState,
): BlockRef[] => {
  const { selection } = state;
  const blocks: BlockRef[] = [];
  if (isCellSelection(selection)) {
    for (const cellPos of selectedCellPositions(state)) {
      const cell = state.doc.nodeAt(cellPos);
      if (!cell) continue;
      cell.forEach((child, offset) => {
        if (isConvertibleBlock(child.type.name))
          blocks.push({ pos: cellPos + 1 + offset, node: child });
      });
    }
    return blocks;
  }
  const { $from } = selection;
  // 单元格内的顶层块是单元格的下一层；表格外保持文档顶层块（块手柄口径）。
  const cellDepth = cellDepthOf($from);
  const blockDepth = cellDepth >= 0 ? cellDepth + 1 : 1;
  if (blockDepth > $from.depth) {
    // 位置正好落在容器内容边界（单元格/文档内容起点）时，$from.pos 就是
    // 第一个子块的起点；PM 的 TextSelection 通常不会停在这里，防御性兜底。
    const node = state.doc.nodeAt($from.pos);
    if (node && isConvertibleBlock(node.type.name))
      blocks.push({ pos: $from.pos, node });
    return blocks;
  }
  const pos = $from.before(blockDepth);
  const node = state.doc.nodeAt(pos);
  if (node && isConvertibleBlock(node.type.name)) blocks.push({ pos, node });
  return blocks;
};

/**
 * 把选区内所有可转换块改成目标类型（一次事务）。返回是否真的发生了修改。
 */
export const convertSelectedBlocks = (
  editor: Editor,
  target: BlockConvertTarget,
  options: ConvertOptions = {},
): boolean => {
  const { state, schema, view } = editor;
  const blocks = convertibleBlocksInSelection(state).filter(
    ({ node }) => !alreadyTarget(node, target),
  );
  if (blocks.length === 0) return false;
  let tr = state.tr;
  for (const { pos, node } of blocks.sort((a, b) => b.pos - a.pos)) {
    const replacements = convertBlock(
      node.toJSON() as Parameters<typeof convertBlock>[0],
      target,
      options,
    );
    tr = tr.replaceWith(
      pos,
      pos + node.nodeSize,
      replacements.map((replacement) => schema.nodeFromJSON(replacement)),
    );
  }
  if (!tr.docChanged) return false;
  view.dispatch(tr.scrollIntoView());
  return true;
};
