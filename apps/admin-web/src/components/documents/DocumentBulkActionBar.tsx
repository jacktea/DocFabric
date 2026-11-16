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
      className="bg-[var(--console-selected)] border-b border-[var(--console-line)] px-4 py-2 flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--console-accent)] font-medium">
        <Icon
          name="check_circle"
          size={16}
          className="text-[var(--console-accent)]"
        />
        <span>
          已选定{" "}
          <strong className="font-semibold tabular-nums">
            {selectedCount}
          </strong>{" "}
          篇文档
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onChangeOwner}
          className="console-button min-h-8 px-2"
        >
          <Icon name="person" size={16} className="text-slate-500" />
          <span>更改负责人</span>
        </button>

        <button
          type="button"
          onClick={onChangeAudience}
          className="console-button min-h-8 px-2"
        >
          <Icon name="groups" size={16} className="text-slate-500" />
          <span>调整受众</span>
        </button>

        <button
          type="button"
          onClick={onArchive}
          className="console-button min-h-8 px-2"
        >
          <Icon name="archive" size={16} className="text-slate-500" />
          <span>归档</span>
        </button>

        <button
          type="button"
          onClick={onClearSelection}
          className="console-button min-h-8 px-2"
        >
          取消选择
        </button>
      </div>
    </div>
  );
};
