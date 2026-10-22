import React from "react";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewNoResults,
  ViewSkeleton,
} from "../common/ListStates.tsx";

interface DocumentEmptyStateProps {
  type: "loading" | "error" | "initial_empty" | "no_results";
  errorMessage?: string;
  onRetry?: () => void;
  onResetFilters?: () => void;
  onCreateDocument?: () => void;
}

/**
 * 文档管理四态（P2-T013 起内部委托共享状态组件，原型 C；
 * 对外 props 与各互斥分支保持不变）。
 */
export const DocumentEmptyState: React.FC<DocumentEmptyStateProps> = ({
  type,
  errorMessage,
  onRetry,
  onResetFilters,
  onCreateDocument,
}) => {
  if (type === "loading") {
    return <ViewSkeleton variant="compact" label="加载知识文档列表中..." />;
  }

  if (type === "error") {
    return (
      <ViewErrorState
        error={{
          message: errorMessage || "服务响应异常，请检查网络连接或权限后重试。",
          err: undefined,
        }}
        title="加载文档列表失败"
        onRetry={onRetry}
      />
    );
  }

  if (type === "no_results") {
    return (
      <ViewNoResults
        title="未找到匹配的文档"
        hint="没有找到符合当前搜索或筛选条件的文档，请尝试清除部分筛选条件或调整搜索词。"
        onReset={onResetFilters}
        resetLabel="重置全部筛选"
      />
    );
  }

  // initial_empty
  return (
    <ViewEmptyState
      icon="article"
      title="暂无知识文档"
      hint="当前项目或空间下尚未创建任何知识文档。开始创建第一篇文档，构建您的产品知识库体系。"
      primary={
        onCreateDocument
          ? { label: "新建第一篇文档", onClick: onCreateDocument }
          : undefined
      }
    />
  );
};
