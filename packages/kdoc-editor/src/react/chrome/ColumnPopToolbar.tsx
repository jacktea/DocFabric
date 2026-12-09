import type { Editor } from "@tiptap/core";
import {
  columnsMetrics,
  deleteCurrentColumn,
  insertColumnAfter,
  insertColumnBefore,
  MAX_COLUMNS,
  removeColumnsBlock,
  resetColumnsEqualWidth,
  setColumnsWidths,
  unwrapColumnsBlock,
} from "../../core/index.ts";
import { Button } from "./EditorPrimitives.tsx";
import { EditorIcon } from "./EditorIcon.tsx";

export interface ColumnPopToolbarProps {
  editor: Editor;
}

/**
 * 分栏容器上下文工具条：支持左/右增栏（上限 6 栏）、删除当前栏（2 栏自动解包）、
 * 等宽/1:2/2:1 预设比例、解包为普通块与删除整组分栏。
 * 在块式 `.block-toolbar` 与传统 `.kdoc-classic-contextual-slot` 共用。
 */
export function ColumnPopToolbar({ editor }: ColumnPopToolbarProps) {
  const ctx = columnsMetrics(editor.state);
  if (!ctx) return null;

  const atMax = ctx.columnCount >= MAX_COLUMNS;
  const allEqual = ctx.widths.every((w) => w === null);
  const isTwoCols = ctx.columnCount === 2;
  const isOneToTwo = isTwoCols && ctx.widths[0] === 33 && ctx.widths[1] === 67;
  const isTwoToOne = isTwoCols && ctx.widths[0] === 67 && ctx.widths[1] === 33;

  return (
    <div
      className="kdoc-context-row kdoc-column-pop-toolbar"
      data-testid="column-pop-toolbar"
      role="group"
      aria-label="分栏操作工具条"
    >
      <span className="kdoc-context-title kdoc-column-pop-title">
        <EditorIcon name="columns" size={14} />
        <span>
          分栏 {ctx.columnIndex + 1}/{ctx.columnCount}
        </span>
      </span>

      <div className="kdoc-column-pop-group" role="group" aria-label="增删栏">
        <Button
          type="button"
          size="2xs"
          variant="ghost"
          className="kdoc-column-pop-btn"
          disabled={atMax}
          title={atMax ? `最多支持 ${MAX_COLUMNS} 栏` : "在当前栏左侧插入新栏"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => insertColumnBefore(editor.view)}
        >
          左侧加栏
        </Button>
        <Button
          type="button"
          size="2xs"
          variant="ghost"
          className="kdoc-column-pop-btn"
          disabled={atMax}
          title={atMax ? `最多支持 ${MAX_COLUMNS} 栏` : "在当前栏右侧插入新栏"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => insertColumnAfter(editor.view)}
        >
          右侧加栏
        </Button>
        <Button
          type="button"
          size="2xs"
          variant="ghost"
          className="kdoc-column-pop-btn"
          title={isTwoCols ? "删除当前栏并将剩余内容解包提升" : "删除当前栏"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => deleteCurrentColumn(editor.view)}
        >
          删除当前栏
        </Button>
      </div>

      <span className="kdoc-column-pop-divider" aria-hidden="true" />

      <div className="kdoc-column-pop-group" role="group" aria-label="列宽预设">
        <Button
          type="button"
          size="2xs"
          variant={allEqual ? "secondary" : "ghost"}
          aria-pressed={allEqual}
          className={`kdoc-column-pop-btn${allEqual ? " is-active" : ""}`}
          title="恢复均分等宽"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => resetColumnsEqualWidth(editor.view)}
        >
          等宽
        </Button>
        <Button
          type="button"
          size="2xs"
          variant={isOneToTwo ? "secondary" : "ghost"}
          aria-pressed={isOneToTwo}
          disabled={!isTwoCols}
          className={`kdoc-column-pop-btn${isOneToTwo ? " is-active" : ""}`}
          title={
            isTwoCols ? "设置为 1:2 列宽比例（33% / 67%）" : "仅两栏时可用"
          }
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setColumnsWidths(editor.view, [33, 67])}
        >
          1:2
        </Button>
        <Button
          type="button"
          size="2xs"
          variant={isTwoToOne ? "secondary" : "ghost"}
          aria-pressed={isTwoToOne}
          disabled={!isTwoCols}
          className={`kdoc-column-pop-btn${isTwoToOne ? " is-active" : ""}`}
          title={
            isTwoCols ? "设置为 2:1 列宽比例（67% / 33%）" : "仅两栏时可用"
          }
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setColumnsWidths(editor.view, [67, 33])}
        >
          2:1
        </Button>
      </div>

      <span className="kdoc-column-pop-divider" aria-hidden="true" />

      <div className="kdoc-column-pop-group" role="group" aria-label="容器操作">
        <Button
          type="button"
          size="2xs"
          variant="ghost"
          className="kdoc-column-pop-btn"
          title="将各栏内容按顺序展开为普通块"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => unwrapColumnsBlock(editor.view)}
        >
          解包为普通块
        </Button>
        <Button
          type="button"
          size="2xs"
          variant="ghost"
          className="kdoc-column-pop-btn kdoc-column-pop-danger"
          title="删除整组分栏"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => removeColumnsBlock(editor.view)}
        >
          删除分栏
        </Button>
      </div>
    </div>
  );
}
