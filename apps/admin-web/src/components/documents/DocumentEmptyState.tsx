import { AsyncState } from "../patterns/index.ts";
import type { ViewError } from "../common/listStates.ts";

export function DocumentEmptyState({
  loading,
  error,
  filtered,
  onRetry,
  onResetFilters,
  onCreateDocument,
}: {
  loading: boolean;
  error: ViewError | null;
  filtered: boolean;
  onRetry: () => void;
  onResetFilters: () => void;
  onCreateDocument?: () => void;
}) {
  if (loading)
    return <AsyncState state="loading" loadingLabel="正在加载文档…" />;
  if (error)
    return (
      <AsyncState
        state="error"
        error={error}
        title="加载文档列表失败"
        primaryAction={{ label: "重试加载", onClick: onRetry }}
      />
    );
  if (filtered)
    return (
      <AsyncState
        state="no-results"
        title="未找到匹配的文档"
        primaryAction={{ label: "重置全部筛选", onClick: onResetFilters }}
      />
    );
  return (
    <AsyncState
      state="empty"
      icon="article"
      title="暂无知识文档"
      primaryAction={
        onCreateDocument
          ? { label: "新建第一篇文档", onClick: onCreateDocument }
          : undefined
      }
    />
  );
}
