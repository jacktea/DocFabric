import { useState, useRef, useEffect } from "react";

interface TableGridPickerProps {
  maxCols?: number;
  maxRows?: number;
  onSelect: (rows: number, cols: number) => void;
  onClose?: () => void;
}

export function TableGridPicker({
  maxCols = 10,
  maxRows = 10,
  onSelect,
  onClose,
}: TableGridPickerProps) {
  const [hovered, setHovered] = useState<{ r: number; c: number }>({
    r: 3,
    c: 4,
  });
  const [isDragging, setIsDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // 全局 mouseup 监听，以便在拖拽松手时完成选择
  useEffect(() => {
    const handleMouseUp = () => {
      if (isDragging) {
        setIsDragging(false);
        if (hovered.r > 0 && hovered.c > 0) {
          onSelect(hovered.r, hovered.c);
          onClose?.();
        }
      }
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [isDragging, hovered, onSelect, onClose]);

  return (
    <div
      ref={containerRef}
      className="table-grid-picker editor-floating-toolbar"
      onMouseLeave={() => {
        if (!isDragging) {
          setHovered({ r: 0, c: 0 });
        }
      }}
    >
      <div className="kdoc-table-grid-header">
        <span className="kdoc-table-grid-title">插入支持富文本的表格</span>
        <span className="kdoc-table-grid-dims">
          {hovered.c > 0 && hovered.r > 0
            ? `${hovered.c} x ${hovered.r}`
            : "请选择"}
        </span>
      </div>

      <div
        className="kdoc-table-grid-matrix"
        style={{
          gridTemplateColumns: `repeat(${maxCols}, minmax(0, 1fr))`,
        }}
        onMouseDown={() => setIsDragging(true)}
      >
        {Array.from({ length: maxRows }).map((_, rIndex) => {
          const r = rIndex + 1;
          return Array.from({ length: maxCols }).map((__, cIndex) => {
            const c = cIndex + 1;
            const isSelected = r <= hovered.r && c <= hovered.c;
            return (
              <button
                key={`${r}-${c}`}
                type="button"
                data-table-grid-cell={`${r}x${c}`}
                aria-label={`${c} 列 × ${r} 行`}
                className={`kdoc-table-grid-cell${isSelected ? " is-active" : ""}`}
                onMouseEnter={() => setHovered({ r, c })}
                onClick={() => {
                  onSelect(r, c);
                  onClose?.();
                }}
              />
            );
          });
        })}
      </div>
    </div>
  );
}
