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
import {
  defaultDocumentService,
  HttpDocumentService,
  type DocumentService,
} from "../../services/documentService.ts";
import { DocumentSummaryStrip } from "./DocumentSummaryStrip.tsx";
import { DocumentSavedViews } from "./DocumentSavedViews.tsx";
import { DocumentToolbar } from "./DocumentToolbar.tsx";
import { DocumentTable } from "./DocumentTable.tsx";
import { DocumentBulkActionBar } from "./DocumentBulkActionBar.tsx";
import { DocumentEmptyState } from "./DocumentEmptyState.tsx";
import { CreateDocumentModal } from "./CreateDocumentModal.tsx";
import { Icon } from "../common/Icon.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { EditorDialog } from "../editor/EditorDialog.tsx";

interface DocumentManagementViewProps {
  currentProject: Project;
  initialCreateOpen?: boolean;
  service?: DocumentService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

export const DocumentManagementView: React.FC<DocumentManagementViewProps> = ({
  currentProject,
  initialCreateOpen = false,
  service,
  demo = false,
}) => {
  const baseService = useMemo(
    () =>
      service ?? (demo ? defaultDocumentService : new HttpDocumentService()),
    [service, demo],
  );
  const [docService, setDocService] = useState<DocumentService>(baseService);
  useEffect(() => setDocService(baseService), [baseService]);

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [versions, setVersions] = useState<string[]>([]);
  const [summary, setSummary] = useState<DocumentSummaryCounts>({
    total: 0,
    draft: 0,
    inReview: 0,
    approved: 0,
    archived: 0,
  });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [loaded, setLoaded] = useState(false);
  // 乱序响应守卫：筛选切换或重连并发时，迟到的旧响应不得覆盖新状态。
  const loadSeq = React.useRef(0);
  const [connectOpen, setConnectOpen] = useState(false);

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

  // 加载文档列表、知识空间与适用版本选项（真实模式读取正式契约）
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const [result, spaceList, versionList] = await Promise.all([
        docService.listDocuments(currentProject.id, filters),
        docService.listSpaces(currentProject.id),
        docService.listVersions(currentProject.id),
      ]);
      if (seq !== loadSeq.current) return;
      setDocuments(result.documents);
      setSummary(result.summary);
      setSpaces(spaceList);
      setVersions(versionList);
      setLoaded(true);
      setSelectedDocIds(new Set()); // 清理跨筛选选择
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [docService, currentProject.id, filters]);

  useEffect(() => {
    void load();
  }, [load]);

  // 当 spaceId 变化时，联动加载该空间的集合（集合筛选依赖空间，ADR-014）
  useEffect(() => {
    if (filters.spaceId && filters.spaceId !== "all") {
      docService
        .listCollections(filters.spaceId)
        .then((cols) => setCollections(cols))
        .catch(() => setCollections([]));
    } else {
      setCollections([]);
    }
  }, [filters.spaceId, docService]);

  // 快捷视图统计指标（"我的文档"判定与"长期草稿"口径由服务按契约能力提供）
  const savedViewCounts = useMemo(() => {
    return {
      total: summary.total,
      my: documents.filter((d) => docService.isMine(d)).length,
      pendingReview: summary.inReview,
      staleDraft: docService.capabilities.timestamps
        ? documents.filter(
            (d) =>
              d.editorialState === "draft" &&
              (d.lastUpdated.includes("天前") || d.lastUpdated.includes("-")),
          ).length
        : null,
    };
  }, [summary, documents, docService]);

  const unavailableViews: SavedViewType[] = docService.capabilities.timestamps
    ? []
    : ["recent", "stale_draft"];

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

  // 打开编辑器：fixture 模式保留演示编辑器开关，真实模式走正式 HttpEditorService
  const openDocument = (doc: DocumentItem, extra = "") => {
    const demoParam = docService.demo ? "&demo=editor" : "";
    window.location.hash = `/project/${currentProject.id}/documents?documentId=${encodeURIComponent(doc.id)}&locale=${encodeURIComponent(doc.locales[0] ?? "zh-CN")}${demoParam}${extra}`;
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

  if (loading) {
    return <ViewSkeleton label="正在加载文档管理列表" />;
  }

  if (error && !loaded) {
    return (
      <div className="flex-1 flex flex-col bg-slate-50/50">
        <ViewErrorState
          error={error}
          title="无法打开文档管理"
          onRetry={() => void load()}
          secondary={
            docService.demo
              ? undefined
              : {
                  label: "连接 Core API",
                  onClick: () => setConnectOpen(true),
                }
          }
        />
        {connectOpen && (
          <CoreConnectDialog
            onClose={() => setConnectOpen(false)}
            onConnect={(baseUrl, token) => {
              setDocService(
                new HttpDocumentService(baseUrl, () => ({
                  Authorization: `Bearer ${token}`,
                })),
              );
              setConnectOpen(false);
            }}
          />
        )}
      </div>
    );
  }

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
            {!docService.demo && (
              <button
                type="button"
                onClick={() => setConnectOpen(true)}
                className="border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 px-3 py-1.5 rounded text-xs font-medium shadow-2xs flex items-center gap-1.5 transition-colors"
              >
                <Icon name="link" size={16} className="text-slate-500" />
                <span>连接 Core API</span>
              </button>
            )}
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
          unavailableViews={unavailableViews}
        />

        {/* 3. 搜索与级联筛选工具栏 */}
        <DocumentToolbar
          spaces={spaces}
          collections={collections}
          filters={filters}
          onFilterChange={handleFilterChange}
          onResetFilters={handleResetFilters}
          versionOptions={docService.demo ? undefined : versions}
          ownerDirectory={docService.capabilities.ownerDirectory}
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
          {error ? (
            <DocumentEmptyState
              type="error"
              errorMessage={error.message}
              onRetry={() => void load()}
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
              onOpenDocument={openDocument}
              onEditDocument={openDocument}
              onSubmitReview={openDocument}
              onReviewNow={(doc) => {
                const targetRev = doc.reviewRevision;
                const revParam =
                  targetRev !== null && targetRev !== undefined
                    ? `&revision=${targetRev}`
                    : "";
                openDocument(doc, `&mode=review${revParam}`);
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
        service={docService}
      />

      {connectOpen && (
        <CoreConnectDialog
          onClose={() => setConnectOpen(false)}
          onConnect={(baseUrl, token) => {
            setDocService(
              new HttpDocumentService(baseUrl, () => ({
                Authorization: `Bearer ${token}`,
              })),
            );
            setConnectOpen(false);
          }}
        />
      )}
    </main>
  );
};

/** 真实模式的 Core 连接入口：凭证仅存于当前页面内存（与概览/版本视图同一模式）。 */
function CoreConnectDialog({
  onClose,
  onConnect,
}: {
  onClose: () => void;
  onConnect: (baseUrl: string, token: string) => void;
}) {
  return (
    <EditorDialog title="连接 Core API" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const f = new FormData(event.currentTarget);
          onConnect(String(f.get("base")), String(f.get("token")));
        }}
      >
        <p className="text-sm text-slate-500">
          凭证仅用于当前页面内存。文档列表、知识空间与适用版本按正式契约
          （listProjectDocuments / listSpaces / listCollections /
          listProjectVersions）加载。
        </p>
        <label className="block">
          API 地址
          <input
            autoFocus
            required
            name="base"
            defaultValue="/api/v1"
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
          />
        </label>
        <label className="block">
          Bearer 凭证
          <input
            required
            name="token"
            type="password"
            autoComplete="off"
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
          />
        </label>
        <button className="px-4 py-2 bg-brand-600 text-white rounded-lg text-xs font-semibold w-full">
          连接并加载
        </button>
      </form>
    </EditorDialog>
  );
}
