import { Button } from "@docfabric/ui/components/button";
import type { Editor } from "@tiptap/core";
import {
  beginBlockDrag,
  blockTypeIcon,
  blockTypeTone,
  computeDualTrackHandlePositions,
  dragBlockRange,
  endBlockDrag,
  isEmptyParagraphBlock,
  safeNodeAt,
  type BlockBox,
  type NestedBlockBox,
} from "../../core/index.ts";
import { EditorIcon, type EditorIconName } from "./EditorIcon.tsx";

export type HandleLayer = "outer" | "mid" | "inner";

export interface NestedBlockHandlesProps {
  editor: Editor;
  outerBlock: BlockBox | null;
  outerVisible: boolean;
  midBlocks?: readonly NestedBlockBox[];
  innerBlock: NestedBlockBox | null;
  innerVisible: boolean;
  activeMenuLayer: HandleLayer | null;
  activeMenuMode: "insert" | "block" | null;
  activeMenuPos?: number | null;
  dragEnabled: boolean;
  onToggleMenu: (
    layer: HandleLayer,
    mode: "insert" | "block",
    block: BlockBox,
  ) => void;
}

interface SingleHandleProps {
  editor: Editor;
  block: BlockBox;
  layer: HandleLayer;
  top: number;
  left: number;
  visible: boolean;
  raised?: boolean;
  compact?: boolean;
  activeMenuMode: "insert" | "block" | null;
  isActiveLayer: boolean;
  dragEnabled: boolean;
  onToggleMenu: (
    layer: HandleLayer,
    mode: "insert" | "block",
    block: BlockBox,
  ) => void;
}

function SingleBlockHandle({
  editor,
  block,
  layer,
  top,
  left,
  visible,
  raised = false,
  compact = false,
  activeMenuMode,
  isActiveLayer,
  dragEnabled,
  onToggleMenu,
}: SingleHandleProps) {
  const node = safeNodeAt(editor.state.doc, block.pos);
  if (!node) return null;
  const isEmpty = isEmptyParagraphBlock(node);
  const handleIcon = blockTypeIcon(node);
  const handleTone = blockTypeTone(node);
  const targetMode = isEmpty ? "insert" : "block";
  const isOpen = isActiveLayer && activeMenuMode === targetMode;

  return (
    <div
      className={`block-handle block-handle--${layer}${visible ? " is-visible" : ""}${raised ? " is-raised" : ""}${compact ? " is-compact" : ""}`}
      data-handle-layer={layer}
      data-testid={
        layer === "inner"
          ? "nested-block-handle"
          : layer === "mid"
            ? "container-block-handle"
            : undefined
      }
      aria-label={
        layer === "inner"
          ? "子块操作"
          : layer === "mid"
            ? "嵌套容器操作"
            : "当前块操作"
      }
      style={{ top, left }}
    >
      <Button
        type="button"
        variant="ghost"
        className={`block-handle-btn${isEmpty ? " is-empty" : " is-block"}${isOpen ? " is-open" : ""}`}
        data-handle-mode={isEmpty ? "empty" : "block"}
        data-handle-layer={layer}
        aria-label={
          isEmpty
            ? layer === "inner"
              ? "在容器内插入内容块"
              : "插入内容块"
            : layer === "inner"
              ? "子块菜单"
              : layer === "mid"
                ? "嵌套容器菜单"
                : "块菜单"
        }
        aria-expanded={isOpen}
        title={
          isEmpty ? "点击选择当前块类型" : "点击弹出块菜单；按住拖动可移动该块"
        }
        draggable={dragEnabled && !isEmpty}
        onMouseDown={(e) => e.preventDefault()}
        onDragStart={(e) => {
          if (isEmpty) {
            e.preventDefault();
            return;
          }
          const range = dragBlockRange(
            editor.state.doc,
            editor.state.selection.from,
            editor.state.selection.to,
            block.pos,
          );
          if (!range) {
            e.preventDefault();
            return;
          }
          if (!beginBlockDrag(editor, range, e.nativeEvent)) {
            e.preventDefault();
          }
        }}
        onDragEnd={() => endBlockDrag(editor)}
        onClick={() => onToggleMenu(layer, targetMode, block)}
      >
        {isEmpty ? (
          <EditorIcon name="plus" size={14} />
        ) : (
          <>
            <span className={`block-handle-type tone-${handleTone}`}>
              <EditorIcon name={handleIcon as EditorIconName} size={14} />
            </span>
            <span className="block-handle-grip">
              <EditorIcon name="grip-vertical" size={12} />
            </span>
          </>
        )}
      </Button>
    </div>
  );
}

/**
 * 内外双轨共存手柄组件（P2-T128）：
 * - 外层手柄固定在顶层块/容器左上外缘；
 * - 内层手柄悬浮于展开容器内部子块左缘；
 * - 坐标与防碰撞避让由 `computeDualTrackHandlePositions` 统一驱动。
 */
export function NestedBlockHandles({
  editor,
  outerBlock,
  outerVisible,
  midBlocks = [],
  innerBlock,
  innerVisible,
  activeMenuLayer,
  activeMenuMode,
  activeMenuPos = null,
  dragEnabled,
  onToggleMenu,
}: NestedBlockHandlesProps) {
  const outerNode = outerBlock
    ? safeNodeAt(editor.state.doc, outerBlock.pos)
    : null;
  const innerNode = innerBlock
    ? safeNodeAt(editor.state.doc, innerBlock.pos)
    : null;
  const midEntries = midBlocks.map((box) => ({
    box,
    node: safeNodeAt(editor.state.doc, box.pos),
  }));
  const midByPos = new Map(
    midEntries.map((entry) => [entry.box.pos, entry.box]),
  );

  const { outer, mid, inner } = computeDualTrackHandlePositions({
    outerBox: outerBlock,
    outerNode,
    midBoxes: midEntries,
    innerBox: innerBlock,
    innerNode,
    activeLayer: activeMenuLayer,
  });

  return (
    <>
      {outerBlock && outer && !outer.hidden && (
        <SingleBlockHandle
          editor={editor}
          block={outerBlock}
          layer="outer"
          top={outer.top}
          left={outer.left}
          visible={outerVisible}
          raised={outer.raised}
          activeMenuMode={activeMenuMode}
          isActiveLayer={activeMenuLayer === "outer"}
          dragEnabled={dragEnabled}
          onToggleMenu={onToggleMenu}
        />
      )}
      {mid.map((placement) => {
        const block = midByPos.get(placement.pos);
        if (!block) return null;
        return (
          <SingleBlockHandle
            key={placement.pos}
            editor={editor}
            block={block}
            layer="mid"
            top={placement.top}
            left={placement.left}
            visible={true}
            raised={placement.raised}
            compact={placement.compact}
            activeMenuMode={activeMenuMode}
            isActiveLayer={
              activeMenuLayer === "mid" && activeMenuPos === placement.pos
            }
            dragEnabled={dragEnabled}
            onToggleMenu={onToggleMenu}
          />
        );
      })}
      {innerBlock && inner && (
        <SingleBlockHandle
          editor={editor}
          block={innerBlock}
          layer="inner"
          top={inner.top}
          left={inner.left}
          visible={innerVisible}
          raised={inner.raised}
          compact={inner.compact}
          activeMenuMode={activeMenuMode}
          isActiveLayer={activeMenuLayer === "inner"}
          dragEnabled={dragEnabled}
          onToggleMenu={onToggleMenu}
        />
      )}
    </>
  );
}
