import { Button } from "./EditorPrimitives.tsx";
import type { Editor } from "@tiptap/core";
import {
  beginBlockDrag,
  blockTypeIcon,
  blockTypeTone,
  computeDualTrackHandlePositions,
  dragBlockRange,
  endBlockDrag,
  isEmptyParagraphBlock,
  isNodeFolded,
  resolveBlockPermissionAt,
  safeNodeAt,
  type BlockBox,
  type FoldAnchorBox,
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
  editorReadOnly?: boolean;
  onCopyBlockLink?: (blockId?: string) => void;
  outerFoldPos?: number | null;
  outerFoldVisible?: boolean;
  innerFoldPos?: number | null;
  innerFoldVisible?: boolean;
  hoverFoldAnchor?: FoldAnchorBox | null;
  collapsedFoldAnchors?: readonly FoldAnchorBox[];
  onToggleFold?: (pos: number) => void;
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
  editorReadOnly?: boolean;
  onCopyBlockLink?: (blockId?: string) => void;
  foldPos?: number | null;
  foldVisible?: boolean;
  onToggleFold?: (pos: number) => void;
  onToggleMenu: (
    layer: HandleLayer,
    mode: "insert" | "block",
    block: BlockBox,
  ) => void;
}

function isFullyLockedPermission(
  perm: ReturnType<typeof resolveBlockPermissionAt>,
): boolean {
  return (
    !perm.edit &&
    !perm.delete &&
    !perm.move &&
    !perm.insertBefore &&
    !perm.insertAfter
  );
}

function hasLockedSectionAncestor(
  state: Editor["state"],
  pos: number,
  editorReadOnly: boolean,
): boolean {
  const clamped = Math.min(Math.max(0, pos), state.doc.content.size);
  const $pos = state.doc.resolve(clamped);
  for (let depth = $pos.depth; depth >= 1; depth -= 1) {
    if ($pos.node(depth).type.name === "section") {
      if (editorReadOnly) return true;
      const ancestorPos = $pos.before(depth);
      if (
        isFullyLockedPermission(resolveBlockPermissionAt(state, ancestorPos))
      ) {
        return true;
      }
    }
  }
  return false;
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
  editorReadOnly = false,
  onCopyBlockLink: _onCopyBlockLink,
  foldPos = null,
  foldVisible = false,
  onToggleFold,
  onToggleMenu,
}: SingleHandleProps) {
  const node = safeNodeAt(editor.state.doc, block.pos);
  if (!node) return null;
  const isEmpty = isEmptyParagraphBlock(node);
  const handleIcon = blockTypeIcon(node);
  const handleTone = blockTypeTone(node);
  const targetMode = isEmpty ? "insert" : "block";
  const isOpen = isActiveLayer && activeMenuMode === targetMode;
  const isFolded = foldPos !== null && isNodeFolded(editor.state, foldPos);
  const showFoldBtn =
    foldPos !== null &&
    visible &&
    (foldVisible || isFolded) &&
    Boolean(onToggleFold);
  const perm = resolveBlockPermissionAt(editor.state, block.pos);
  const allLocked = editorReadOnly || isFullyLockedPermission(perm);
  const suppressLockBadge =
    allLocked &&
    hasLockedSectionAncestor(editor.state, block.pos, editorReadOnly);
  const showHandleBtn = !allLocked || !suppressLockBadge;
  if (allLocked && !showHandleBtn && !showFoldBtn) {
    return null;
  }

  return (
    <div
      className={`block-handle block-handle--${layer}${visible ? " is-visible" : ""}${raised ? " is-raised" : ""}${compact ? " is-compact" : ""}${allLocked ? " is-readonly" : ""}`}
      data-handle-layer={layer}
      data-testid={
        layer === "inner"
          ? "nested-block-handle"
          : layer === "mid"
            ? "container-block-handle"
            : undefined
      }
      aria-label={
        allLocked
          ? "只读块操作"
          : layer === "inner"
            ? "子块操作"
            : layer === "mid"
              ? "嵌套容器操作"
              : "当前块操作"
      }
      style={{ top, left }}
    >
      {showHandleBtn && (
        <Button
          type="button"
          variant="ghost"
          className={`block-handle-btn${allLocked ? " is-readonly" : isEmpty ? " is-empty" : " is-block"}${isOpen && !editorReadOnly ? " is-open" : ""}`}
          data-handle-mode={
            allLocked ? "readonly" : isEmpty ? "empty" : "block"
          }
          data-handle-layer={layer}
          data-testid={allLocked ? "block-readonly-lock" : undefined}
          disabled={editorReadOnly}
          aria-label={
            allLocked
              ? "只读块菜单"
              : isEmpty
                ? layer === "inner"
                  ? "在容器内插入内容块"
                  : "插入内容块"
                : layer === "inner"
                  ? "子块菜单"
                  : layer === "mid"
                    ? "嵌套容器菜单"
                    : "块菜单"
          }
          aria-expanded={!editorReadOnly && isOpen}
          title={
            editorReadOnly
              ? "只读模式"
              : allLocked
                ? "只读块，点击弹出菜单（可复制或复制块链接）"
                : isEmpty
                  ? "点击选择当前块类型"
                  : perm.move
                    ? "点击弹出块菜单；按住拖动可移动该块"
                    : "点击弹出块菜单"
          }
          draggable={dragEnabled && !allLocked && !isEmpty && perm.move}
          onMouseDown={(e) => e.preventDefault()}
          onDragStart={(e) => {
            if (allLocked || isEmpty || !perm.move) {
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
          onClick={() => {
            if (editorReadOnly) return;
            onToggleMenu(layer, allLocked ? "block" : targetMode, block);
          }}
        >
          {allLocked ? (
            <span className="block-handle-type is-readonly">
              <EditorIcon name="lock" size={13} />
            </span>
          ) : isEmpty ? (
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
      )}
      {showFoldBtn && foldPos !== null && (
        <Button
          type="button"
          variant="ghost"
          className={`block-fold-btn${isFolded ? " is-collapsed" : ""}`}
          data-testid="block-fold-toggle"
          data-fold-pos={foldPos}
          aria-label={isFolded ? "展开" : "收起"}
          aria-expanded={!isFolded}
          title={isFolded ? "展开" : "收起"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleFold?.(foldPos);
          }}
        >
          <EditorIcon name="caret-down" size={10} />
        </Button>
      )}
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
  editorReadOnly = false,
  onCopyBlockLink,
  outerFoldPos = null,
  outerFoldVisible = false,
  innerFoldPos = null,
  innerFoldVisible = false,
  hoverFoldAnchor = null,
  collapsedFoldAnchors = [],
  onToggleFold,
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

  const activeHandleFoldPositions = new Set<number>();
  if (
    outerBlock &&
    outer &&
    !outer.hidden &&
    outerVisible &&
    outerFoldPos !== null &&
    outerFoldVisible
  ) {
    activeHandleFoldPositions.add(outerFoldPos);
  }
  if (
    innerBlock &&
    inner &&
    innerVisible &&
    innerFoldPos !== null &&
    innerFoldVisible
  ) {
    activeHandleFoldPositions.add(innerFoldPos);
  }
  if (hoverFoldAnchor) {
    activeHandleFoldPositions.add(hoverFoldAnchor.pos);
  }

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
          editorReadOnly={editorReadOnly}
          onCopyBlockLink={onCopyBlockLink}
          foldPos={outerFoldPos}
          foldVisible={outerFoldVisible}
          onToggleFold={onToggleFold}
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
            editorReadOnly={editorReadOnly}
            onCopyBlockLink={onCopyBlockLink}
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
          editorReadOnly={editorReadOnly}
          onCopyBlockLink={onCopyBlockLink}
          foldPos={innerFoldPos}
          foldVisible={innerFoldVisible}
          onToggleFold={onToggleFold}
          onToggleMenu={onToggleMenu}
        />
      )}
      {hoverFoldAnchor &&
        onToggleFold &&
        (() => {
          const isFolded = isNodeFolded(editor.state, hoverFoldAnchor.pos);
          return (
            <Button
              type="button"
              variant="ghost"
              className={`block-fold-standalone${isFolded ? " is-collapsed" : ""}`}
              data-testid="block-fold-toggle"
              data-fold-pos={hoverFoldAnchor.pos}
              aria-label={isFolded ? "展开" : "收起"}
              aria-expanded={!isFolded}
              title={isFolded ? "展开" : "收起"}
              style={{
                top: hoverFoldAnchor.top + hoverFoldAnchor.line - 11,
                left: hoverFoldAnchor.left,
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onToggleFold(hoverFoldAnchor.pos);
              }}
            >
              <EditorIcon name="caret-down" size={10} />
            </Button>
          );
        })()}
      {onToggleFold &&
        collapsedFoldAnchors.map((anchor) => {
          if (activeHandleFoldPositions.has(anchor.pos)) return null;
          return (
            <Button
              key={`collapsed-${anchor.pos}`}
              type="button"
              variant="ghost"
              className="block-fold-standalone is-collapsed"
              data-testid="block-fold-toggle"
              data-fold-pos={anchor.pos}
              aria-label="展开"
              aria-expanded={false}
              title="展开"
              style={{
                top: anchor.top + anchor.line - 11,
                left: anchor.left,
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onToggleFold(anchor.pos);
              }}
            >
              <EditorIcon name="caret-down" size={10} />
            </Button>
          );
        })}
    </>
  );
}
