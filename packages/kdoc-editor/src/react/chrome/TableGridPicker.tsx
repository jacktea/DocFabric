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
      className="table-grid-picker editor-floating-toolbar bg-white border rounded-lg p-3.5 w-72 select-none z-50 animate-in fade-in zoom-in-95 duration-100"
      onMouseLeave={() => {
        if (!isDragging) {
          setHovered({ r: 0, c: 0 });
        }
      }}
    >
      <div className="flex items-center justify-between text-xs mb-3 px-1">
        <span className="font-medium text-slate-700 text-xs">
          插入支持富文本的表格
        </span>
        <span className="font-mono text-slate-600 font-semibold text-xs tracking-wide">
          {hovered.c > 0 && hovered.r > 0
            ? `${hovered.c} x ${hovered.r}`
            : "请选择"}
        </span>
      </div>

      <div
        className="grid gap-1 bg-slate-50/80 p-2.5 rounded-lg border border-slate-100 cursor-pointer"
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
                className={`w-5 h-5 rounded-[2px] transition-colors duration-75 cursor-pointer ${
                  isSelected
                    ? "bg-indigo-300"
                    : "bg-slate-200/70 hover:bg-slate-300"
                }`}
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
