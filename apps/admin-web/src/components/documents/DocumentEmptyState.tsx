import React from "react";
import { Icon } from "../common/Icon.tsx";

interface DocumentEmptyStateProps {
  type: "loading" | "error" | "initial_empty" | "no_results";
  errorMessage?: string;
  onRetry?: () => void;
  onResetFilters?: () => void;
  onCreateDocument?: () => void;
}

export const DocumentEmptyState: React.FC<DocumentEmptyStateProps> = ({
  type,
  errorMessage,
  onRetry,
  onResetFilters,
  onCreateDocument,
}) => {
  if (type === "loading") {
    return (
      <div className="p-12 flex flex-col items-center justify-center space-y-4">
        <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs text-slate-500 font-medium">
          加载知识文档列表中...
        </p>
      </div>
    );
  }

  if (type === "error") {
    return (
      <div className="p-12 flex flex-col items-center justify-center text-center space-y-3">
        <div className="w-10 h-10 rounded-full bg-red-50 text-red-600 flex items-center justify-center border border-red-200">
          <Icon name="error_outline" size={20} />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-slate-800">
            加载文档列表失败
          </h3>
          <p className="text-xs text-slate-500 mt-1 max-w-sm">
            {errorMessage || "服务响应异常，请检查网络连接或权限后重试。"}
          </p>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-2 bg-indigo-600 text-white px-3 py-1.5 rounded text-xs font-medium hover:bg-indigo-700 transition-colors shadow-xs"
          >
            重试加载
          </button>
        )}
      </div>
    );
  }

  if (type === "no_results") {
    return (
      <div className="p-16 flex flex-col items-center justify-center text-center space-y-3">
        <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center">
          <Icon name="search_off" size={24} />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-slate-800">
            未找到匹配的文档
          </h3>
          <p className="text-xs text-slate-500 mt-1 max-w-sm">
            没有找到符合当前搜索或筛选条件的文档，请尝试清除部分筛选条件或调整搜索词。
          </p>
        </div>
        {onResetFilters && (
          <button
            type="button"
            onClick={onResetFilters}
            className="mt-2 bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 px-3.5 py-1.5 rounded text-xs font-medium transition-colors shadow-2xs"
          >
            重置全部筛选
          </button>
        )}
      </div>
    );
  }

  // initial_empty
  return (
    <div className="p-16 flex flex-col items-center justify-center text-center space-y-3">
      <div className="w-12 h-12 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center border border-indigo-100">
        <Icon name="article" size={24} />
      </div>
      <div>
        <h3 className="text-sm font-semibold text-slate-800">暂无知识文档</h3>
        <p className="text-xs text-slate-500 mt-1 max-w-sm">
          当前项目或空间下尚未创建任何知识文档。开始创建第一篇文档，构建您的产品知识库体系。
        </p>
      </div>
      {onCreateDocument && (
        <button
          type="button"
          onClick={onCreateDocument}
          className="mt-2 bg-indigo-600 text-white px-3.5 py-1.5 rounded text-xs font-medium hover:bg-indigo-700 transition-colors shadow-xs flex items-center gap-1.5"
        >
          <Icon name="add" size={16} />
          <span>新建第一篇文档</span>
        </button>
      )}
    </div>
  );
};
