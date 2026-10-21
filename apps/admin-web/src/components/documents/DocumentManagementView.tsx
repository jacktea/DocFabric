import React, { useState, useEffect, useCallback, useMemo } from "react";
import type {
  Project,
  DocumentItem,
  SpaceItem,
  CollectionItem,
  DocumentFilterParams,
  DocumentSummaryCounts,
  SavedViewType,
} from "../../types.ts";
import { defaultDocumentService } from "../../services/documentService.ts";
import { DocumentSummaryStrip } from "./DocumentSummaryStrip.tsx";
import { DocumentSavedViews } from "./DocumentSavedViews.tsx";
import { DocumentToolbar } from "./DocumentToolbar.tsx";
import { DocumentTable } from "./DocumentTable.tsx";
import { DocumentBulkActionBar } from "./DocumentBulkActionBar.tsx";
import { DocumentEmptyState } from "./DocumentEmptyState.tsx";
import { CreateDocumentModal } from "./CreateDocumentModal.tsx";
import { Icon } from "../common/Icon.tsx";

interface DocumentManagementViewProps {
  currentProject: Project;
  initialCreateOpen?: boolean;
}

export const DocumentManagementView: React.FC<DocumentManagementViewProps> = ({
  currentProject,
  initialCreateOpen = false,
}) => {
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [summary, setSummary] = useState<DocumentSummaryCounts>({
    total: 0,
    draft: 0,
    inReview: 0,
    approved: 0,
    archived: 0,
  });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 筛选与视图状态
  const [filters, setFilters] = useState<DocumentFilterParams>({
    search: "",
    spaceId: "all",
    collectionId: "all",
    editorialState: "all",
    version: "all",
    audience: "all",
    locale: "all",
    owner: "all",
    view: "all",
  });

  // 表格多选
  const [selectedDocIds, setSelectedDocIds] = useState<Set<string>>(new Set());

  // 弹窗状态
  const [createModalOpen, setCreateModalOpen] = useState(initialCreateOpen);

  // 分页状态
  const [pageSize, setPageSize] = useState(50);
  const [currentPage, setCurrentPage] = useState(1);

  // 1. 加载当前项目的所有知识空间
  const loadSpaces = useCallback(async () => {
    try {
      const sps = await defaultDocumentService.listSpaces(currentProject.id);
      setSpaces(sps);
    } catch {
      // 容错保留
    }
  }, [currentProject.id]);

  // 2. 加载当前选定空间下的集合
  const loadCollections = useCallback(async (spaceId: string) => {
    if (!spaceId || spaceId === "all") {
      setCollections([]);
      return;
    }
    try {
      const cols = await defaultDocumentService.listCollections(spaceId);
      setCollections(cols);
    } catch {
      setCollections([]);
    }
  }, []);

  // 3. 加载文档列表与态势统计
  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await defaultDocumentService.listDocuments(
        currentProject.id,
        filters,
      );
      setDocuments(result.documents);
      setSummary(result.summary);
      setSelectedDocIds(new Set()); // 清理跨筛选选择
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("加载文档列表失败，请重试");
      }
    } finally {
      setLoading(false);
    }
  }, [currentProject.id, filters]);

  // 初始化加载 Spaces
  useEffect(() => {
    loadSpaces();
  }, [loadSpaces]);

  // 当 spaceId 变化时，联动加载 Collections
  useEffect(() => {
    if (filters.spaceId && filters.spaceId !== "all") {
      loadCollections(filters.spaceId);
    } else {
      setCollections([]);
    }
  }, [filters.spaceId, loadCollections]);

  // 依赖 filters 触发文档检索
  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  // 快捷视图统计指标
  const savedViewCounts = useMemo(() => {
    return {
      total: summary.total,
      my: documents.filter(
        (d) =>
          d.ownerName.includes("李文华") || d.lastUpdatedBy.includes("李文华"),
      ).length,
      pendingReview: summary.inReview,
      staleDraft: documents.filter(
        (d) =>
          d.editorialState === "draft" &&
          (d.lastUpdated.includes("天前") || d.lastUpdated.includes("-")),
      ).length,
    };
  }, [summary, documents]);

  // 筛选器变更处理器
  const handleFilterChange = (newFilters: Partial<DocumentFilterParams>) => {
    setFilters((prev) => ({
      ...prev,
      ...newFilters,
    }));
    setCurrentPage(1);
  };

  // 重置筛选
  const handleResetFilters = () => {
    setFilters({
      search: "",
      spaceId: "all",
      collectionId: "all",
      editorialState: "all",
      version: "all",
      audience: "all",
      locale: "all",
      owner: "all",
      view: "all",
    });
    setCurrentPage(1);
  };

  // 切换快捷视图
  const handleSelectView = (view: SavedViewType) => {
    setFilters((prev) => ({
      ...prev,
      view,
    }));
    setCurrentPage(1);
  };

  // 选择行
  const handleToggleSelect = (id: string) => {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // 全选/取消全选
  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedDocIds(new Set(documents.map((d) => d.id)));
    } else {
      setSelectedDocIds(new Set());
    }
  };

  // 成功新建文档后的回调
  const handleDocumentCreated = (newDoc: DocumentItem) => {
    setDocuments((prev) => [newDoc, ...prev]);
    setSummary((prev) => ({
      ...prev,
      total: prev.total + 1,
      draft: prev.draft + 1,
    }));
  };

  // 批量操作处理 (安全操作示例)
  const handleBulkChangeOwner = () => {
    alert(`批量修改 ${selectedDocIds.size} 篇文档的负责人`);
  };

  const handleBulkChangeAudience = () => {
    alert(`批量修改 ${selectedDocIds.size} 篇文档的受众范围`);
  };

  const handleBulkArchive = () => {
    if (
      confirm(
        `确定将选中的 ${selectedDocIds.size} 篇文档移入归档吗？归档后文档将冻结编辑并从活跃检索中排除。`,
      )
    ) {
      setDocuments((prev) =>
        prev.map((d) =>
          selectedDocIds.has(d.id)
            ? { ...d, editorialState: "archived", revisionText: "已归档" }
            : d,
        ),
      );
      setSelectedDocIds(new Set());
    }
  };

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-slate-50 overflow-y-auto">
      <div className="p-6 max-w-7xl w-full mx-auto space-y-4">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              文档
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              管理 {currentProject.name}{" "}
              项目中的全部知识文档、工作状态与内容归属。
            </p>
          </div>

          {/* Header Actions */}
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => alert("导入文档功能待后续接入")}
              className="border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 px-3 py-1.5 rounded text-xs font-medium shadow-2xs flex items-center gap-1.5 transition-colors"
            >
              <Icon name="file_upload" size={16} className="text-slate-500" />
              <span>导入文档</span>
            </button>

            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="bg-indigo-600 text-white px-3.5 py-1.5 rounded text-xs font-medium hover:bg-indigo-700 shadow-xs flex items-center gap-1.5 transition-all active:scale-[0.99]"
            >
              <Icon name="add" size={16} />
              <span>新建文档</span>
            </button>
          </div>
        </div>

        {/* 1. 单行编校态势指标条 */}
        <DocumentSummaryStrip summary={summary} />

        {/* 2. 视图快捷筛选胶囊 */}
        <DocumentSavedViews
          activeView={filters.view ?? "all"}
          onSelectView={handleSelectView}
          counts={savedViewCounts}
        />

        {/* 3. 搜索与级联筛选工具栏 */}
        <DocumentToolbar
          spaces={spaces}
          collections={collections}
          filters={filters}
          onFilterChange={handleFilterChange}
          onResetFilters={handleResetFilters}
        />

        {/* 4. 高密度企业级文档表格与状态矩阵 */}
        <div className="bg-white border border-slate-200/90 rounded-lg overflow-hidden shadow-2xs">
          {/* 批量操作条 */}
          <DocumentBulkActionBar
            selectedCount={selectedDocIds.size}
            onClearSelection={() => setSelectedDocIds(new Set())}
            onChangeOwner={handleBulkChangeOwner}
            onChangeAudience={handleBulkChangeAudience}
            onArchive={handleBulkArchive}
          />

          {/* 状态机判断与渲染 */}
          {loading ? (
            <DocumentEmptyState type="loading" />
          ) : error ? (
            <DocumentEmptyState
              type="error"
              errorMessage={error}
              onRetry={loadDocuments}
            />
          ) : summary.total === 0 ? (
            <DocumentEmptyState
              type="initial_empty"
              onCreateDocument={() => setCreateModalOpen(true)}
            />
          ) : documents.length === 0 ? (
            <DocumentEmptyState
              type="no_results"
              onResetFilters={handleResetFilters}
            />
          ) : (
            <DocumentTable
              documents={documents}
              selectedDocIds={selectedDocIds}
              onToggleSelect={handleToggleSelect}
              onSelectAll={handleSelectAll}
              onOpenDocument={(doc) => {
                window.location.hash = `/project/${currentProject.id}/documents?documentId=${encodeURIComponent(doc.id)}&locale=${encodeURIComponent(doc.locales[0] ?? "zh-CN")}&demo=editor`;
              }}
              onEditDocument={(doc) => {
                window.location.hash = `/project/${currentProject.id}/documents?documentId=${encodeURIComponent(doc.id)}&locale=${encodeURIComponent(doc.locales[0] ?? "zh-CN")}&demo=editor`;
              }}
              onSubmitReview={(doc) => {
                window.location.hash = `/project/${currentProject.id}/documents?documentId=${encodeURIComponent(doc.id)}&locale=${encodeURIComponent(doc.locales[0] ?? "zh-CN")}&demo=editor`;
              }}
              onReviewNow={(doc) => {
                const targetRev = doc.reviewRevision;
                const revParam =
                  targetRev !== null && targetRev !== undefined
                    ? `&revision=${targetRev}`
                    : "";
                window.location.hash = `/project/${currentProject.id}/documents?documentId=${encodeURIComponent(doc.id)}&locale=${encodeURIComponent(doc.locales[0] ?? "zh-CN")}&demo=editor&mode=review${revParam}`;
              }}
              onCreateNewDraft={(doc) =>
                alert(`基于当前已批准版本创建新草稿: ${doc.title}`)
              }
            />
          )}

          {/* 底部紧凑分页栏 */}
          {!loading && !error && documents.length > 0 && (
            <div className="border-t border-slate-200 px-4 py-2.5 bg-slate-50/60 flex flex-wrap items-center justify-between text-xs text-slate-500 gap-3 font-medium">
              <div className="flex items-center gap-3">
                <span>
                  显示 1–{documents.length} / 共{" "}
                  <strong className="text-slate-700 font-semibold">
                    {summary.total}
                  </strong>{" "}
                  篇文档
                </span>
                <div className="flex items-center gap-1.5 pl-3 border-l border-slate-200">
                  <span>每页:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value))}
                    className="border border-slate-200 text-xs py-0.5 px-2 rounded bg-white text-slate-700 focus:outline-none focus:border-indigo-600 cursor-pointer"
                  >
                    <option value={50}>50 条</option>
                    <option value={20}>20 条</option>
                    <option value={100}>100 条</option>
                  </select>
                </div>
              </div>

              {/* 页码按钮 */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="border border-slate-200 bg-white hover:bg-slate-50 px-2 py-1 rounded text-slate-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  上一页
                </button>
                <button
                  type="button"
                  className="w-6 h-6 rounded bg-slate-900 text-white font-medium flex items-center justify-center text-xs shadow-2xs"
                >
                  1
                </button>
                <button
                  type="button"
                  disabled
                  className="border border-slate-200 bg-white hover:bg-slate-50 px-2 py-1 rounded text-slate-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 新建文档弹窗 */}
      <CreateDocumentModal
        projectId={currentProject.id}
        spaces={spaces}
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        onSuccess={handleDocumentCreated}
      />
    </main>
  );
};
