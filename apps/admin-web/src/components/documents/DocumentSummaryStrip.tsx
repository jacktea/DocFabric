import React from "react";
import type { DocumentSummaryCounts } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

interface DocumentSummaryStripProps {
  summary: DocumentSummaryCounts;
}

export const DocumentSummaryStrip: React.FC<DocumentSummaryStripProps> = ({
  summary,
}) => {
  return (
    <div className="border border-slate-200/90 bg-white rounded-lg p-3 px-4 flex flex-wrap items-center justify-between gap-3 shadow-2xs text-xs">
      <div className="flex items-center gap-6 divide-x divide-slate-100 overflow-x-auto">
        {/* 全部文档 */}
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-slate-500 font-medium">全部文档</span>
          <span
            className="text-slate-900 font-bold text-base"
            data-testid="summary-total"
          >
            {summary.total}
          </span>
          <span className="text-[11px] text-slate-400">篇</span>
        </div>

        {/* 草稿 */}
        <div className="pl-6 flex items-center gap-2 shrink-0">
          <span className="text-slate-500 font-medium">草稿</span>
          <span
            className="text-amber-700 font-semibold text-xs bg-amber-50 px-2 py-0.5 rounded border border-amber-200/80"
            data-testid="summary-draft"
          >
            {summary.draft} 篇
          </span>
        </div>

        {/* 审核中 */}
        <div className="pl-6 flex items-center gap-2 shrink-0">
          <span className="text-slate-500 font-medium">审核中</span>
          <span
            className="text-orange-700 font-semibold text-xs bg-orange-50 px-2 py-0.5 rounded border border-orange-200/80"
            data-testid="summary-in-review"
          >
            {summary.inReview} 篇
          </span>
        </div>

        {/* 已批准 */}
        <div className="pl-6 flex items-center gap-2 shrink-0">
          <span className="text-slate-500 font-medium">已批准</span>
          <span
            className="text-emerald-700 font-semibold text-xs bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200/80"
            data-testid="summary-approved"
          >
            {summary.approved} 篇
          </span>
        </div>

        {/* 已归档 */}
        <div className="pl-6 flex items-center gap-2 shrink-0">
          <span className="text-slate-500 font-medium">已归档</span>
          <span
            className="text-slate-600 font-semibold text-xs bg-slate-100 px-2 py-0.5 rounded border border-slate-200"
            data-testid="summary-archived"
          >
            {summary.archived} 篇
          </span>
        </div>
      </div>

      <div className="text-[11px] text-slate-400 flex items-center gap-1.5 shrink-0">
        <Icon name="info" size={14} className="text-slate-400" />
        <span>文档状态反映编校阶段；发布状态由发布站点独立管理</span>
      </div>
    </div>
  );
};
