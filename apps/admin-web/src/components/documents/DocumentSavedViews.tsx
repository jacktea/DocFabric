import React from "react";
import type { SavedViewType } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

interface DocumentSavedViewsProps {
  activeView: SavedViewType;
  onSelectView: (view: SavedViewType) => void;
  counts: {
    total: number;
    my: number;
    pendingReview: number;
    staleDraft: number;
  };
}

export const DocumentSavedViews: React.FC<DocumentSavedViewsProps> = ({
  activeView,
  onSelectView,
  counts,
}) => {
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 text-xs font-medium">
      {/* 全部文档 */}
      <button
        type="button"
        onClick={() => onSelectView("all")}
        className={`px-3 py-1 rounded-full font-medium shrink-0 flex items-center gap-1.5 transition-colors ${
          activeView === "all"
            ? "bg-slate-900 text-white shadow-2xs"
            : "bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
        }`}
      >
        <span>全部文档</span>
        <span
          className={`text-[10px] px-1.5 py-0.2 rounded-full ${
            activeView === "all"
              ? "bg-slate-800 text-slate-200"
              : "bg-slate-100 text-slate-500"
          }`}
        >
          {counts.total}
        </span>
      </button>

      {/* 我的文档 */}
      <button
        type="button"
        onClick={() => onSelectView("my")}
        className={`px-3 py-1 rounded-full font-medium shrink-0 flex items-center gap-1.5 transition-colors ${
          activeView === "my"
            ? "bg-slate-900 text-white shadow-2xs"
            : "bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
        }`}
      >
        <span>我的文档</span>
        <span
          className={`text-[10px] px-1.5 py-0.2 rounded-full ${
            activeView === "my"
              ? "bg-slate-800 text-slate-200"
              : "bg-slate-100 text-slate-500"
          }`}
        >
          {counts.my}
        </span>
      </button>

      {/* 等待我审核 */}
      <button
        type="button"
        onClick={() => onSelectView("pending_review")}
        className={`px-3 py-1 rounded-full font-medium shrink-0 flex items-center gap-1.5 transition-colors ${
          activeView === "pending_review"
            ? "bg-slate-900 text-white shadow-2xs"
            : "bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
        }`}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-orange-500" />
        <span>等待我审核</span>
        <span
          className={`text-[10px] font-semibold px-1.5 py-0.2 rounded-full ${
            activeView === "pending_review"
              ? "bg-orange-500 text-white"
              : "bg-orange-50 text-orange-600 border border-orange-200/50"
          }`}
        >
          {counts.pendingReview}
        </span>
      </button>

      {/* 最近更新 */}
      <button
        type="button"
        onClick={() => onSelectView("recent")}
        className={`px-3 py-1 rounded-full font-medium shrink-0 flex items-center gap-1 transition-colors ${
          activeView === "recent"
            ? "bg-slate-900 text-white shadow-2xs"
            : "bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
        }`}
      >
        <Icon
          name="schedule"
          size={14}
          className={
            activeView === "recent" ? "text-slate-300" : "text-slate-400"
          }
        />
        <span>最近更新</span>
      </button>

      {/* 长期草稿 */}
      <button
        type="button"
        onClick={() => onSelectView("stale_draft")}
        className={`px-3 py-1 rounded-full font-medium shrink-0 flex items-center gap-1.5 transition-colors ${
          activeView === "stale_draft"
            ? "bg-slate-900 text-white shadow-2xs"
            : "bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
        }`}
      >
        <span>长期草稿</span>
        <span
          className={`text-[10px] px-1.5 py-0.2 rounded-full ${
            activeView === "stale_draft"
              ? "bg-amber-500 text-white"
              : "bg-amber-50 text-amber-700"
          }`}
        >
          {counts.staleDraft}
        </span>
      </button>
    </div>
  );
};
