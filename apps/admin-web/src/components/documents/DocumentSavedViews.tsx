import React from "react";
import type { SavedViewType } from "../../types.ts";

interface DocumentSavedViewsProps {
  activeView: SavedViewType;
  onSelectView: (view: SavedViewType) => void;
  counts: {
    total: number;
    my: number;
    pendingReview: number;
    /** 契约未提供时间戳口径时为 null（真实模式显式不可用，不伪造计数）。 */
    staleDraft: number | null;
  };
  /** 正式契约没有口径的快捷视图：禁用并显式标记，而不是伪数据。 */
  unavailableViews?: SavedViewType[];
}

export const DocumentSavedViews: React.FC<DocumentSavedViewsProps> = ({
  activeView,
  onSelectView,
  counts,
  unavailableViews = [],
}) => {
  const views: { id: SavedViewType; label: string; count?: number | null }[] = [
    { id: "all", label: "全部文档", count: counts.total },
    { id: "my", label: "我的文档", count: counts.my },
    { id: "pending_review", label: "等待我审核", count: counts.pendingReview },
    { id: "recent", label: "最近更新" },
    { id: "stale_draft", label: "长期草稿", count: counts.staleDraft },
  ];

  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="group"
      aria-label="文档视图"
    >
      {views.map(({ id, label, count }) => {
        const unavailable = unavailableViews.includes(id);
        return (
          <button
            key={id}
            type="button"
            disabled={unavailable}
            title={
              unavailable ? "当前数据未提供更新时间，无法使用此视图" : undefined
            }
            aria-pressed={activeView === id}
            onClick={() => onSelectView(id)}
            className="console-button aria-pressed:border-brand-200 aria-pressed:bg-[var(--console-selected)] aria-pressed:text-brand-800"
          >
            <span>{label}</span>
            {unavailable ? (
              <span className="console-count">未开放</span>
            ) : count != null ? (
              <span className="console-count">{count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
};
