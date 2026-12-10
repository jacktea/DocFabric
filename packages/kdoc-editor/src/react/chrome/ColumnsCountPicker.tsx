import { useState, useRef, useEffect, useCallback } from "react";
import { Button } from "./EditorPrimitives.tsx";

export interface ColumnsCountPickerProps {
  minCols?: number;
  maxCols?: number;
  onSelect: (cols: number) => void;
  onClose?: () => void;
}

export function ColumnsCountPicker({
  minCols = 2,
  maxCols = 6,
  onSelect,
  onClose,
}: ColumnsCountPickerProps) {
  const safeMin = Math.max(2, Math.min(maxCols, minCols));
  const [hovered, setHovered] = useState<number>(safeMin);
  const [isDragging, setIsDragging] = useState(false);
  const committedRef = useRef(false);

  const commit = useCallback(
    (cols: number) => {
      if (committedRef.current) return;
      const clamped = Math.max(safeMin, Math.min(maxCols, cols));
      committedRef.current = true;
      onSelect(clamped);
      onClose?.();
    },
    [safeMin, maxCols, onSelect, onClose],
  );

  // 全局 mouseup 监听，以便在拖拽松手时完成栏数选择
  useEffect(() => {
    const handleMouseUp = () => {
      if (isDragging) {
        setIsDragging(false);
        if (hovered >= safeMin) {
          commit(hovered);
        }
      }
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [isDragging, hovered, safeMin, commit]);

  return (
    <div
      className="columns-count-picker editor-floating-toolbar"
      role="dialog"
      aria-label="选择分栏数量"
      data-testid="columns-count-picker"
      onMouseLeave={() => {
        if (!isDragging) {
          setHovered(0);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          e.stopPropagation();
          setHovered((prev) =>
            prev >= safeMin ? Math.max(safeMin, prev - 1) : safeMin,
          );
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          setHovered((prev) =>
            prev >= safeMin ? Math.min(maxCols, prev + 1) : safeMin,
          );
        } else if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commit(hovered >= safeMin ? hovered : safeMin);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose?.();
        }
      }}
    >
      <div className="kdoc-columns-picker-header">
        <span className="kdoc-columns-picker-title">选择栏数</span>
        <span className="kdoc-columns-picker-count">
          {hovered >= safeMin ? hovered : "请选择"}
        </span>
      </div>

      <div
        className="kdoc-columns-picker-grid"
        style={{
          gridTemplateColumns: `repeat(${maxCols}, minmax(0, 1fr))`,
        }}
        onMouseDown={() => setIsDragging(true)}
      >
        {Array.from({ length: maxCols }).map((_, idx) => {
          const col = idx + 1;
          const targetCount = Math.max(safeMin, col);
          const isSelected = hovered >= safeMin && col <= hovered;
          return (
            <Button
              key={col}
              type="button"
              variant="ghost"
              data-columns-picker-bar={col}
              aria-label={`${targetCount} 栏`}
              className={`kdoc-columns-picker-bar${isSelected ? " is-active" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setHovered(targetCount)}
              onFocus={() => setHovered(targetCount)}
              onClick={() => commit(targetCount)}
            />
          );
        })}
      </div>
    </div>
  );
}
