import React from "react";
import { Icon } from "../common/Icon.tsx";

interface DocumentBulkActionBarProps {
  selectedCount: number;
  onClearSelection: () => void;
  onChangeOwner?: () => void;
  onChangeAudience?: () => void;
  onArchive?: () => void;
}

export const DocumentBulkActionBar: React.FC<DocumentBulkActionBarProps> = ({
  selectedCount,
  onClearSelection,
  onChangeOwner,
  onChangeAudience,
  onArchive,
}) => {
  if (selectedCount === 0) return null;

  return (
    <div
      id="bulk-action-bar"
      className="bg-indigo-50/95 border-b border-indigo-100 px-4 py-2 flex items-center justify-between transition-all animate-fadeIn"
    >
      <div className="flex items-center gap-2 text-xs text-indigo-900 font-medium">
        <Icon name="check_circle" size={16} className="text-indigo-600" />
        <span>
          已选定 <strong className="font-bold">{selectedCount}</strong> 篇文档
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onChangeOwner}
          className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 px-2.5 py-1 rounded text-xs font-medium shadow-2xs flex items-center gap-1 transition-colors"
        >
          <Icon name="person" size={14} className="text-slate-500" />
          <span>更改负责人</span>
        </button>

        <button
          type="button"
          onClick={onChangeAudience}
          className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 px-2.5 py-1 rounded text-xs font-medium shadow-2xs flex items-center gap-1 transition-colors"
        >
          <Icon name="groups" size={14} className="text-slate-500" />
          <span>调整受众</span>
        </button>

        <button
          type="button"
          onClick={onArchive}
          className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 px-2.5 py-1 rounded text-xs font-medium shadow-2xs flex items-center gap-1 transition-colors"
        >
          <Icon name="archive" size={14} className="text-slate-500" />
          <span>归档</span>
        </button>

        <div className="h-3.5 w-px bg-indigo-200 mx-1" />

        <button
          type="button"
          onClick={onClearSelection}
          className="text-xs text-slate-500 hover:text-slate-800 transition-colors"
        >
          取消选择
        </button>
      </div>
    </div>
  );
};
