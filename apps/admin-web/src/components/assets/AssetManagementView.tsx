import React, { useState, useEffect, useMemo } from "react";
import type { Project } from "../../types.ts";
import type {
  Asset,
  AssetCitation,
  AssetService,
  AssetUploadTask,
  AssetVersion,
} from "../../services/assetService.ts";
import {
  FixtureAssetService,
  HttpAssetService,
} from "../../services/assetService.ts";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { CoreConnectDialog } from "../common/CoreConnectDialog.tsx";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewNoResults,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

/** Browser File → standard padded base64 (no data URL prefix). */
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

interface AssetManagementViewProps {
  currentProject: Project;
  assetService?: AssetService;
  initialSelectedAssetId?: string;
  onOpenUpload?: () => void;
  /** ?demo=fixture keeps the T009 offline journey; default is real Core. */
  demo?: boolean;
}

export const AssetManagementView: React.FC<AssetManagementViewProps> = ({
  currentProject,
  assetService,
  initialSelectedAssetId,
  demo = false,
}) => {
  const { connection, connect } = useCoreConnection();
  const demoMode = demo && connection === null;
  const baseService = useMemo(
    () =>
      assetService ??
      (demoMode
        ? new FixtureAssetService()
        : new HttpAssetService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          )),
    [assetService, demoMode, connection],
  );
  const [service, setService] = useState<AssetService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const [connectOpen, setConnectOpen] = useState(false);
  const capabilities = service.capabilities;

  const [assets, setAssets] = useState<Asset[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  /** Write-path failures stay inline so the authorized library is not replaced. */
  const [actionError, setActionError] = useState<ViewError | null>(null);

  // Filters & State
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [usageFilter, setUsageFilter] = useState<"all" | "used" | "unused">(
    "all",
  );
  const [sortBy, setSortBy] = useState<"updated" | "name" | "citations">(
    "updated",
  );
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [page, setPage] = useState(1);
  const pageSize = 6;

  // Selected Asset & Inspector
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(
    initialSelectedAssetId ?? null,
  );
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [citations, setCitations] = useState<AssetCitation[]>([]);
  const [citationCounts, setCitationCounts] = useState<Record<string, number>>(
    {},
  );
  const [citationsExpanded, setCitationsExpanded] = useState(false);

  // Upload Task Queue State (matches prototype upload progress & error retry).
  // Real Core mode starts empty: the demo queue is not core-verified data.
  const [uploadTasks, setUploadTasks] = useState<AssetUploadTask[]>(() =>
    demo
      ? [
          {
            id: "task-1",
            fileName: "system_topology_v3.png",
            fileSize: 2048576,
            progress: 78,
            status: "uploading",
          },
          {
            id: "task-2",
            fileName: "error_log_sample.svg",
            fileSize: 49152,
            progress: 30,
            status: "failed",
            error: "网络超时 (503)",
          },
        ]
      : [],
  );

  // Exact current-version metadata from the contract (Asset has no bytes/media).
  const [versionMeta, setVersionMeta] = useState<AssetVersion | null>(null);
  const [versionHistory, setVersionHistory] = useState<AssetVersion[]>([]);
  // Strong ETag of the selected Asset representation (If-Match basis).
  const [assetEtag, setAssetEtag] = useState("");

  // Modals
  const [modal, setModal] = useState<
    "upload" | "replace" | "edit_alt" | "versions" | null
  >(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  // Load Assets
  const loadAssets = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await service.listAssets(currentProject.id, {
        search: search.trim() || undefined,
        type: typeFilter,
        usage: usageFilter,
        sort: sortBy,
        limit: 100, // retrieve items for pagination
      });
      setAssets(res.items);
      setTotalCount(res.totalCount);
      if (!selectedAssetId && res.items.length > 0) {
        setSelectedAssetId(res.items[0].assetId);
      }
    } catch (e) {
      setError(
        viewErrorFrom(e instanceof Error ? e : new Error("获取素材列表失败")),
      );
    } finally {
      setLoading(false);
    }
  }, [
    currentProject.id,
    search,
    typeFilter,
    usageFilter,
    sortBy,
    service,
    selectedAssetId,
  ]);

  useEffect(() => {
    loadAssets();
  }, [loadAssets]);

  // Load citations when selected asset changes
  useEffect(() => {
    if (!selectedAssetId) {
      setCitations([]);
      return;
    }
    if (!capabilities.citations) {
      setCitations([]);
      return;
    }
    service.getCitations(selectedAssetId, currentProject.id).then((c) => {
      setCitations(c);
    });
  }, [selectedAssetId, currentProject.id, service, capabilities.citations]);

  // Load citation counts for all assets in the current list
  useEffect(() => {
    let active = true;
    if (assets.length === 0 || !capabilities.citations) {
      setCitationCounts({});
      return;
    }
    Promise.all(
      assets.map(async (a) => {
        try {
          const c = await service.getCitations(a.assetId, currentProject.id);
          return [a.assetId, c.length] as const;
        } catch {
          return [a.assetId, 0] as const;
        }
      }),
    ).then((pairs) => {
      if (active) {
        setCitationCounts(Object.fromEntries(pairs));
      }
    });
    return () => {
      active = false;
    };
  }, [assets, currentProject.id, service, capabilities.citations]);

  // Load the exact selected version metadata (bytes/mediaType/sha256/createdAt).
  useEffect(() => {
    let active = true;
    if (!selectedAssetId) {
      setVersionMeta(null);
      return;
    }
    const asset = assets.find((a) => a.assetId === selectedAssetId);
    if (!asset) {
      setVersionMeta(null);
      return;
    }
    service
      .getAssetVersion(asset.assetId, asset.currentVersion)
      .then((v) => {
        if (active) setVersionMeta(v);
      })
      .catch(() => {
        if (active) setVersionMeta(null);
      });
    service
      .getAsset(asset.assetId)
      .then((tagged) => {
        if (active) setAssetEtag(tagged.etag);
      })
      .catch(() => {
        if (active) setAssetEtag("");
      });
    return () => {
      active = false;
    };
  }, [selectedAssetId, assets, service]);

  // Version history comes from listAssetVersions, never a synthesized range.
  useEffect(() => {
    let active = true;
    if (modal !== "versions" || !selectedAssetId) {
      setVersionHistory([]);
      return;
    }
    service
      .listAssetVersions(selectedAssetId)
      .then((versions) => {
        if (active) setVersionHistory(versions);
      })
      .catch(() => {
        if (active) setVersionHistory([]);
      });
    return () => {
      active = false;
    };
  }, [modal, selectedAssetId, service]);

  const handleDownload = async () => {
    if (!selectedAsset) return;
    try {
      const content = await service.getAssetVersionContent(
        selectedAsset.assetId,
        selectedAsset.currentVersion,
      );
      const binary = atob(content.content);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1)
        bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(
        new Blob([bytes], { type: content.mediaType }),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = selectedAsset.name;
      anchor.click();
      URL.revokeObjectURL(url);
      setFeedbackMsg(
        `已下载 ${selectedAsset.name} (v${selectedAsset.currentVersion} 精确版本字节)`,
      );
      setTimeout(() => setFeedbackMsg(null), 3000);
    } catch (err) {
      setActionError({
        message:
          "下载失败: " + (err instanceof Error ? err.message : String(err)),
        err,
      });
    }
  };

  const selectedAsset = assets.find((a) => a.assetId === selectedAssetId);

  // Upload Queue Retry Action
  const handleRetryUpload = (taskId: string) => {
    setUploadTasks((prev) =>
      prev.map((t) =>
        t.id === taskId
          ? { ...t, status: "uploading", progress: 85, error: undefined }
          : t,
      ),
    );
    setTimeout(() => {
      setUploadTasks((prev) =>
        prev.map((t) =>
          t.id === taskId ? { ...t, status: "completed", progress: 100 } : t,
        ),
      );
      setFeedbackMsg("上传任务已恢复并重试成功！");
      setTimeout(() => setFeedbackMsg(null), 3000);
    }, 600);
  };

  const handleCancelUpload = (taskId: string) => {
    setUploadTasks((prev) => prev.filter((t) => t.id !== taskId));
  };

  // Replace Asset handler — real bytes come from the selected file, never a
  // synthesized placeholder.
  const handleReplaceSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedAsset) return;
    const form = new FormData(e.currentTarget);
    const file = form.get("file");
    const mediaType =
      (form.get("mediaType") as string) ||
      (file instanceof File && file.type) ||
      "image/png";
    let content: string;
    if (file instanceof File && file.size > 0) {
      content = await fileToBase64(file);
    } else if (demo) {
      content =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    } else {
      setActionError({
        message: "真实 Core 模式必须选择要上传的源文件；不会发送占位字节。",
        err: undefined,
      });
      return;
    }

    try {
      const newVersion = await service.replaceAsset(selectedAsset.assetId, {
        mediaType,
        content,
      });
      setFeedbackMsg(
        `已成功替换为 v${newVersion.version} 版本，旧版本不可变并保留历史引用`,
      );
      setTimeout(() => setFeedbackMsg(null), 4000);
      setModal(null);
      await loadAssets();
    } catch (err) {
      setActionError({
        message:
          "替换失败: " + (err instanceof Error ? err.message : String(err)),
        err,
      });
    }
  };

  // Update default AltText handler
  const handleEditAltSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedAsset) return;
    const form = new FormData(e.currentTarget);
    const newAlt = (form.get("defaultAltText") as string) ?? "";
    const newName = (form.get("name") as string) || selectedAsset.name;

    try {
      const tagged = assetEtag
        ? { value: selectedAsset, etag: assetEtag }
        : await service.getAsset(selectedAsset.assetId);
      const updated = await service.updateAsset(
        selectedAsset.assetId,
        { defaultAltText: newAlt, name: newName },
        tagged.etag,
      );
      setAssetEtag(updated.etag);
      setFeedbackMsg("素材默认元数据已更新（仅影响未覆写的后续引用）");
      setTimeout(() => setFeedbackMsg(null), 3000);
      setModal(null);
      await loadAssets();
    } catch (err) {
      setActionError({
        message:
          "更新失败: " + (err instanceof Error ? err.message : String(err)),
        err,
      });
      if ((err as { status?: number }).status === 412) {
        // Reload the representation so the next save uses the fresh ETag.
        try {
          const fresh = await service.getAsset(selectedAsset.assetId);
          setAssetEtag(fresh.etag);
        } catch {
          setAssetEtag("");
        }
      }
    }
  };

  // Create new asset handler — real bytes from the chosen file.
  const handleCreateSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = form.get("name") as string;
    const file = form.get("file");
    const mediaType =
      (form.get("mediaType") as string) ||
      (file instanceof File && file.type) ||
      "image/png";
    const defaultAltText = (form.get("defaultAltText") as string) || "";
    let content: string;
    if (file instanceof File && file.size > 0) {
      content = await fileToBase64(file);
    } else if (demo) {
      content =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    } else {
      setActionError({
        message: "真实 Core 模式必须选择要上传的源文件；不会发送占位字节。",
        err: undefined,
      });
      return;
    }

    try {
      const created = await service.createAsset(currentProject.id, {
        name,
        mediaType,
        content,
        defaultAltText,
      });
      setFeedbackMsg(`素材 ${created.name} 已创建，首个不可变版本为 v1`);
      setTimeout(() => setFeedbackMsg(null), 3000);
      setModal(null);
      await loadAssets();
      setSelectedAssetId(created.assetId);
    } catch (err) {
      setActionError({
        message:
          "上传失败: " + (err instanceof Error ? err.message : String(err)),
        err,
      });
    }
  };

  // Pagination calculation
  const totalPages = Math.max(1, Math.ceil(assets.length / pageSize));
  const currentAssets = assets.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div className="flex flex-1 h-full overflow-hidden bg-slate-50 text-slate-800">
      {/* Center Main Canvas */}
      <main className="flex-1 flex flex-col bg-white overflow-hidden min-w-0 border-r border-slate-200">
        {/* Sub-header & Action Controls */}
        <div className="px-6 pt-5 pb-3 border-b border-slate-200 flex-shrink-0 bg-white">
          <div className="flex items-start justify-between mb-3">
            <div>
              <div className="flex items-baseline gap-2">
                <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                  素材库
                </h1>
                <span className="text-xs text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md font-medium">
                  {capabilities.totalCount
                    ? `${totalCount} 个素材`
                    : `已载入 ${assets.length} 项（契约未提供总数）`}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1 max-w-2xl">
                项目级多媒体与图表静态资产中心。已发布站点对素材建立不可变哈希版本锁定，支持同名替换生成新版本。
              </p>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                type="button"
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 text-xs font-medium flex items-center gap-1.5 shadow-xs transition-colors"
              >
                <span className="material-symbols-outlined text-[16px] text-slate-400">
                  checklist
                </span>
                <span>批量管理</span>
              </button>
              <button
                type="button"
                onClick={() => setModal("upload")}
                className="h-8 px-3.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">
                  upload
                </span>
                <span>+ 上传素材</span>
              </button>
            </div>
          </div>

          {/* Filter & Search Toolbar */}
          <div className="flex items-center justify-between gap-3 pt-2">
            <div className="relative flex-1 max-w-md">
              <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[16px]">
                search
              </span>
              <input
                type="text"
                className="w-full h-8 pl-8 pr-3 text-xs bg-slate-50 border border-slate-200 rounded-md focus:border-indigo-600 focus:bg-white outline-none transition-colors"
                placeholder="搜索素材名称、标签或引用路径..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <select
                aria-label="素材类型过滤"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="h-8 px-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700 outline-none hover:bg-slate-50"
              >
                <option value="all">全部类型 (图片, SVG, 架构图, PDF)</option>
                <option value="png">PNG 图片</option>
                <option value="svg">SVG 矢量图</option>
                <option value="image">所有图片</option>
              </select>

              <select
                aria-label="使用状态过滤"
                value={usageFilter}
                disabled={!capabilities.usageFilter}
                onChange={(e) => setUsageFilter(e.target.value as any)}
                className="h-8 px-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700 outline-none hover:bg-slate-50 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <option value="all">
                  {capabilities.usageFilter
                    ? "使用状态 (全部)"
                    : "使用状态：未提供（无引用聚合操作）"}
                </option>
                <option value="used">引用中</option>
                <option value="unused">未引用</option>
              </select>

              <select
                aria-label="排序方式"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="h-8 px-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700 outline-none hover:bg-slate-50"
              >
                <option value="updated" disabled={!capabilities.updatedAt}>
                  最新更新{capabilities.updatedAt ? "" : "（未提供时间戳）"}
                </option>
                <option value="name">文件名 A-Z</option>
                <option value="citations" disabled={!capabilities.citations}>
                  引用数降序{capabilities.citations ? "" : "（未提供）"}
                </option>
              </select>

              <div className="flex items-center border border-slate-200 rounded-md p-0.5 bg-slate-100 ml-1">
                <button
                  type="button"
                  onClick={() => setViewMode("grid")}
                  className={`h-6 px-2 rounded text-xs flex items-center gap-1 ${
                    viewMode === "grid"
                      ? "bg-white text-indigo-700 font-semibold shadow-xs"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                  aria-label="网格视图"
                >
                  <span className="material-symbols-outlined text-[15px]">
                    grid_view
                  </span>
                  <span>网格</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  className={`h-6 px-2 rounded text-xs flex items-center gap-1 ${
                    viewMode === "list"
                      ? "bg-white text-indigo-700 font-semibold shadow-xs"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                  aria-label="列表视图"
                >
                  <span className="material-symbols-outlined text-[15px]">
                    format_list_bulleted
                  </span>
                  <span>列表</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Feedback Alert */}
        {actionError && (
          <div
            role="alert"
            className="mx-6 mt-3 p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 text-xs flex items-center justify-between"
          >
            <span>{actionError.message}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-rose-600 hover:text-rose-900"
            >
              关闭
            </button>
          </div>
        )}
        {feedbackMsg && (
          <div className="mx-6 mt-3 p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-emerald-800 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-emerald-600">
                check_circle
              </span>
              <span>{feedbackMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedbackMsg(null)}
              className="text-emerald-600 hover:text-emerald-900"
            >
              <span className="material-symbols-outlined text-[16px]">
                close
              </span>
            </button>
          </div>
        )}

        {/* Scrollable Canvas */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {/* Top Inset: Upload Progress / Error Simulation Banner */}
          {uploadTasks.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                <span>异步上传任务队列 ({uploadTasks.length} 个任务)</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {uploadTasks.map((task) =>
                  task.status === "uploading" ? (
                    <div
                      key={task.id}
                      className="p-3 bg-slate-50 border border-indigo-200 rounded-lg flex flex-col justify-between shadow-xs"
                    >
                      <div className="flex items-center justify-between text-xs mb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="material-symbols-outlined text-indigo-600 text-[18px] animate-spin">
                            sync
                          </span>
                          <span className="text-slate-800 font-medium truncate">
                            上传中: {task.fileName}
                          </span>
                          <span className="text-indigo-600 font-mono text-[11px]">
                            ({task.progress}%)
                          </span>
                        </div>
                        <span className="text-slate-400 text-[11px] shrink-0">
                          剩余 4 秒
                        </span>
                      </div>
                      <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                        <div
                          className="bg-indigo-600 h-full rounded-full transition-all duration-300"
                          style={{ width: `${task.progress}%` }}
                        />
                      </div>
                    </div>
                  ) : task.status === "failed" ? (
                    <div
                      key={task.id}
                      className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between shadow-xs"
                    >
                      <div className="flex items-center gap-2 overflow-hidden min-w-0">
                        <span className="material-symbols-outlined text-red-600 text-[18px] shrink-0">
                          error
                        </span>
                        <span className="text-slate-800 font-medium text-xs truncate">
                          上传失败: {task.fileName} ({task.error ?? "网络异常"})
                        </span>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0 text-xs">
                        <button
                          type="button"
                          onClick={() => handleRetryUpload(task.id)}
                          className="text-indigo-600 hover:underline font-semibold cursor-pointer"
                        >
                          重试
                        </button>
                        <span className="text-slate-300">|</span>
                        <button
                          type="button"
                          onClick={() => handleCancelUpload(task.id)}
                          className="text-slate-500 hover:text-slate-800 cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      key={task.id}
                      className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center justify-between shadow-xs text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="material-symbols-outlined text-emerald-600 text-[18px]">
                          check_circle
                        </span>
                        <span className="text-slate-800 font-medium">
                          上传成功: {task.fileName}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCancelUpload(task.id)}
                        className="text-slate-400 hover:text-slate-600"
                      >
                        清除
                      </button>
                    </div>
                  ),
                )}
              </div>
            </div>
          )}

          {/* Asset Grid Mode */}
          {loading ? (
            <ViewSkeleton variant="compact" label="正在加载素材资源…" />
          ) : error ? (
            <ViewErrorState
              error={error}
              title="载入素材库遇到错误"
              onRetry={loadAssets}
              secondary={{
                label: "连接 Core API",
                onClick: () => setConnectOpen(true),
              }}
            />
          ) : assets.length === 0 ? (
            search.trim() || usageFilter !== "all" ? (
              <ViewNoResults
                title="素材库暂无匹配内容"
                hint="没有素材符合当前搜索与筛选条件"
                onReset={() => {
                  setSearch("");
                  setUsageFilter("all");
                }}
              />
            ) : (
              <ViewEmptyState
                icon="perm_media"
                title="素材库暂无内容"
                hint="点击上方“+ 上传素材”添加新的媒体或架构图"
              />
            )
          ) : viewMode === "grid" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-3 gap-4">
              {currentAssets.map((asset) => {
                const isSelected = asset.assetId === selectedAssetId;
                const citCount = citationCounts[asset.assetId] ?? 0;

                return (
                  <div
                    key={asset.assetId}
                    onClick={() => {
                      setSelectedAssetId(asset.assetId);
                      setInspectorOpen(true);
                    }}
                    className={`group relative bg-white rounded-lg overflow-hidden transition-all cursor-pointer ${
                      isSelected
                        ? "border-2 border-indigo-600 shadow-md ring-2 ring-indigo-500/20"
                        : "border border-slate-200 hover:border-slate-300 hover:shadow-sm"
                    }`}
                  >
                    {/* Top badging */}
                    <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5">
                      <span className="h-5 px-1.5 bg-indigo-600 text-white rounded text-[10px] font-semibold uppercase tracking-wider flex items-center shadow-xs">
                        v{asset.currentVersion} {isSelected ? "选中" : ""}
                      </span>
                    </div>

                    {/* Thumbnail preview */}
                    <div className="h-36 w-full bg-slate-900 border-b border-slate-100 flex items-center justify-center p-2 overflow-hidden relative">
                      {asset.name.endsWith(".svg") ? (
                        <div className="w-16 h-16 rounded border border-slate-700 flex items-center justify-center bg-slate-800 text-slate-300">
                          <span className="material-symbols-outlined text-[36px]">
                            polyline
                          </span>
                        </div>
                      ) : asset.name.includes("schema") ||
                        asset.name.includes("database") ? (
                        <div className="w-16 h-16 rounded border border-slate-700 flex items-center justify-center bg-slate-800 text-indigo-400">
                          <span className="material-symbols-outlined text-[36px]">
                            database
                          </span>
                        </div>
                      ) : asset.name.includes("role") ? (
                        <div className="w-16 h-16 rounded border border-slate-700 flex items-center justify-center bg-slate-800 text-amber-400">
                          <span className="material-symbols-outlined text-[36px]">
                            badge
                          </span>
                        </div>
                      ) : (
                        <div className="w-16 h-16 rounded border border-slate-700 flex items-center justify-center bg-slate-800 text-indigo-300">
                          <span className="material-symbols-outlined text-[36px]">
                            account_tree
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Card Body */}
                    <div className="p-3">
                      <div className="flex items-start justify-between gap-1 mb-1">
                        <h3
                          className="text-xs font-semibold text-slate-800 truncate"
                          title={asset.name}
                        >
                          {asset.name}
                        </h3>
                      </div>
                      <div className="flex items-center gap-1.5 mb-2">
                        {(asset.tags ?? ["素材"]).map((tag) => (
                          <span
                            key={tag}
                            className="px-1.5 py-0.2 bg-slate-100 text-slate-600 rounded text-[10px]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] text-slate-400">
                        <span className="font-mono">
                          {asset.mediaType ??
                            (capabilities.byteSize
                              ? asset.name.split(".").pop()?.toUpperCase()
                              : "格式见版本")}{" "}
                          ·{" "}
                          {asset.dimensions ??
                            (capabilities.dimensions
                              ? "1920x1080"
                              : "未提供")}{" "}
                          ·{" "}
                          {asset.byteSize
                            ? `${(asset.byteSize / 1024).toFixed(0)} KB`
                            : capabilities.byteSize
                              ? "1.2 MB"
                              : "字节数未提供"}
                        </span>
                        <span
                          className={`font-medium ${citCount > 0 ? "text-indigo-600" : "text-slate-400"}`}
                        >
                          {!capabilities.citations
                            ? "引用信息未开放"
                            : citCount > 0
                              ? `引用: ${citCount} 处`
                              : "未使用"}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Asset List Mode */
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium">
                    <tr>
                      <th className="py-2.5 px-3">名称与版本</th>
                      <th className="py-2.5 px-3">格式与大小</th>
                      <th className="py-2.5 px-3">默认 AltText</th>
                      <th className="py-2.5 px-3">引用位置</th>
                      <th className="py-2.5 px-3">更新时间</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {currentAssets.map((asset) => {
                      const isSelected = asset.assetId === selectedAssetId;
                      return (
                        <tr
                          key={asset.assetId}
                          onClick={() => {
                            setSelectedAssetId(asset.assetId);
                            setInspectorOpen(true);
                          }}
                          className={`hover:bg-slate-50 cursor-pointer ${
                            isSelected ? "bg-indigo-50/60" : ""
                          }`}
                        >
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2">
                              <span className="font-mono px-1 bg-slate-100 text-slate-700 rounded text-[10px]">
                                v{asset.currentVersion}
                              </span>
                              <span className="font-medium text-slate-800">
                                {asset.name}
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-500 text-[11px]">
                            {asset.mediaType ??
                              versionMeta?.mediaType ??
                              "未提供"}{" "}
                            ·{" "}
                            {(asset.byteSize ?? versionMeta?.byteSize)
                              ? `${((asset.byteSize ?? versionMeta?.byteSize ?? 0) / 1024).toFixed(0)} KB`
                              : "未提供"}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 italic truncate max-w-xs">
                            {asset.defaultAltText || "—"}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`font-medium ${
                                (citationCounts[asset.assetId] ?? 0) > 0
                                  ? "text-indigo-600"
                                  : "text-slate-400"
                              }`}
                            >
                              {!capabilities.citations
                                ? "引用信息未开放"
                                : (citationCounts[asset.assetId] ?? 0) > 0
                                  ? `${citationCounts[asset.assetId]} 处引用`
                                  : "未引用"}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-400 text-[11px]">
                            {asset.updatedAt
                              ? new Date(asset.updatedAt).toLocaleDateString()
                              : capabilities.updatedAt
                                ? "2026-10-18"
                                : "未提供"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Pagination Controls */}
          <div className="flex items-center justify-between pt-3 pb-1 border-t border-slate-200 text-xs">
            <div className="text-slate-500 text-[11px]">
              显示{" "}
              <span className="font-medium text-slate-800">
                {assets.length === 0 ? 0 : (page - 1) * pageSize + 1}–
                {Math.min(page * pageSize, assets.length)}
              </span>{" "}
              / 共{" "}
              <span className="font-medium text-slate-800">
                {assets.length}
              </span>{" "}
              项 · 每页 {pageSize} 项 · 共 {totalPages} 页
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="h-7 px-2 border border-slate-200 rounded text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed bg-white flex items-center gap-0.5"
              >
                <span className="material-symbols-outlined text-[14px]">
                  chevron_left
                </span>
                上一页
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPage(p)}
                  className={`h-7 w-7 rounded text-xs flex items-center justify-center font-medium ${
                    p === page
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "border border-slate-200 text-slate-700 hover:bg-slate-50 bg-white"
                  }`}
                >
                  {p}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="h-7 px-2 border border-slate-200 rounded text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed bg-white flex items-center gap-0.5"
              >
                下一页
                <span className="material-symbols-outlined text-[14px]">
                  chevron_right
                </span>
              </button>
            </div>
          </div>
        </div>
      </main>

      {/* RIGHT INSPECTOR PANEL (~340px) */}
      {inspectorOpen && selectedAsset && (
        <aside
          className="max-xl:fixed max-xl:inset-y-0 max-xl:right-0 max-xl:z-40 max-xl:shadow-2xl w-[340px] h-full bg-white border-l border-slate-200 flex flex-col flex-shrink-0 z-20"
          aria-label="素材详情面板"
        >
          {/* Inspector Header */}
          <div className="h-11 px-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/50">
            <span className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[16px] text-indigo-600">
                info
              </span>
              素材详情与引用快照
            </span>
            <button
              type="button"
              onClick={() => setInspectorOpen(false)}
              className="text-slate-400 hover:text-slate-700 p-1 rounded"
              aria-label="关闭面板"
            >
              <span className="material-symbols-outlined text-[16px]">
                close
              </span>
            </button>
          </div>

          {/* Inspector Content */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
            {/* Preview image */}
            <div className="relative rounded border border-slate-200 overflow-hidden bg-slate-900 group">
              <div className="w-full h-40 flex items-center justify-center text-slate-400">
                {selectedAsset.name.endsWith(".svg") ? (
                  <span className="material-symbols-outlined text-[54px] text-white/80">
                    polyline
                  </span>
                ) : selectedAsset.name.includes("schema") ||
                  selectedAsset.name.includes("database") ? (
                  <span className="material-symbols-outlined text-[54px] text-indigo-400">
                    database
                  </span>
                ) : (
                  <span className="material-symbols-outlined text-[54px] text-indigo-300">
                    account_tree
                  </span>
                )}
              </div>
              <span className="absolute bottom-2 right-2 px-1.5 py-0.5 bg-black/70 text-white rounded text-[10px] font-mono">
                {selectedAsset.dimensions ??
                  (capabilities.dimensions ? "1920 × 1080" : "尺寸未提供")}
              </span>
              <span className="absolute top-2 left-2 px-1.5 py-0.5 bg-indigo-600 text-white rounded text-[10px] font-semibold">
                当前: v{selectedAsset.currentVersion}
              </span>
            </div>

            {/* Metadata Specification Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  元数据属性
                </h4>
                <button
                  type="button"
                  onClick={() => setModal("versions")}
                  className="text-indigo-600 hover:underline text-[11px] font-medium"
                >
                  版本历史 ({selectedAsset.currentVersion})
                </button>
              </div>

              <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200 space-y-2 text-xs">
                <div className="flex justify-between items-baseline">
                  <span className="text-slate-500">文件名:</span>
                  <span
                    className="font-mono font-medium text-slate-800 truncate max-w-[190px]"
                    title={selectedAsset.name}
                  >
                    {selectedAsset.name}
                  </span>
                </div>
                <div className="flex justify-between items-baseline">
                  <span className="text-slate-500">尺寸与比例:</span>
                  <span className="text-slate-800 font-mono">
                    {selectedAsset.dimensions ??
                      (capabilities.dimensions
                        ? "1920 × 1080 px (16:9)"
                        : "未提供（契约无尺寸字段）")}
                  </span>
                </div>
                <div className="flex justify-between items-baseline">
                  <span className="text-slate-500">格式与大小:</span>
                  <span className="text-slate-800 font-mono">
                    {versionMeta?.mediaType ??
                      selectedAsset.mediaType ??
                      "未提供"}{" "}
                    ·{" "}
                    {(versionMeta?.byteSize ?? selectedAsset.byteSize)
                      ? `${(((versionMeta?.byteSize ?? selectedAsset.byteSize) as number) / 1024).toFixed(0)} KB`
                      : "未提供"}
                  </span>
                </div>
                <div className="flex justify-between items-baseline">
                  <span className="text-slate-500">SHA-256:</span>
                  <span
                    className="text-slate-600 font-mono text-[10px] truncate max-w-[190px]"
                    title={versionMeta?.sha256 ?? ""}
                  >
                    {versionMeta?.sha256 ?? "未提供"}
                  </span>
                </div>
                <div className="pt-1.5 border-t border-slate-200/80">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-slate-500 font-medium">
                      替代文本 (Alt Text 默认值):
                    </span>
                    <button
                      type="button"
                      onClick={() => setModal("edit_alt")}
                      className="text-indigo-600 hover:underline text-[11px] font-medium cursor-pointer"
                    >
                      [编辑]
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-700 bg-white p-1.5 rounded border border-slate-200 leading-relaxed italic">
                    “{selectedAsset.defaultAltText || "未设置默认 AltText"}”
                  </p>
                  <span className="text-[10px] text-slate-400 block mt-1">
                    在素材库维护全局默认值，文档引用节点可按上下文独立覆写
                  </span>
                </div>
                <div className="flex justify-between items-baseline pt-1 border-t border-slate-200/80 text-[11px]">
                  <span className="text-slate-500">上传者:</span>
                  <span className="text-slate-800 font-medium">
                    {selectedAsset.uploader ?? "未提供（契约无上传者字段）"} ·{" "}
                    {selectedAsset.updatedAt
                      ? new Date(selectedAsset.updatedAt).toLocaleDateString()
                      : versionMeta?.createdAt
                        ? `版本创建 ${new Date(versionMeta.createdAt).toLocaleDateString()}`
                        : "未提供"}
                  </span>
                </div>
              </div>
            </div>

            {/* 站点与文档引用 (Citations) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <h4 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                    站点与文档引用
                  </h4>
                  <span className="text-[11px] text-slate-700 font-medium">
                    {capabilities.citations
                      ? `(共 ${citations.length} 处 / 展示 ${
                          citationsExpanded
                            ? citations.length
                            : Math.min(4, citations.length)
                        } 处)`
                      : "（契约未提供引用聚合）"}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded font-mono">
                    不可变锁定
                  </span>
                  {citations.length > 4 && (
                    <button
                      type="button"
                      onClick={() => setCitationsExpanded(!citationsExpanded)}
                      className="text-indigo-600 hover:underline text-[11px] font-medium cursor-pointer"
                    >
                      {citationsExpanded
                        ? "收起"
                        : `查看全部 (${citations.length})`}
                    </button>
                  )}
                </div>
              </div>

              {!capabilities.citations ? (
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 text-center text-slate-400 text-xs">
                  引用信息未开放：正式契约没有素材引用聚合操作，此处不显示推测的文档或站点引用。
                </div>
              ) : citations.length === 0 ? (
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 text-center text-slate-400 text-xs italic">
                  当前素材未在任何文档或站点中被引用
                </div>
              ) : (
                <div className="space-y-1.5">
                  {(citationsExpanded ? citations : citations.slice(0, 4)).map(
                    (cit) => (
                      <div
                        key={cit.id}
                        className="p-2 rounded-lg border border-slate-200 bg-white hover:border-indigo-300 transition-colors flex items-center justify-between text-xs"
                      >
                        <div className="flex items-center gap-1.5 truncate min-w-0">
                          <span className="material-symbols-outlined text-[15px] text-slate-400 shrink-0">
                            {cit.type === "document" ? "article" : "language"}
                          </span>
                          <span
                            className="text-slate-800 truncate font-medium"
                            title={cit.title}
                          >
                            {cit.title}
                          </span>
                        </div>
                        <span
                          className={`font-mono text-[10px] px-1.5 py-0.5 rounded flex-shrink-0 ${
                            cit.lockedVersion === selectedAsset.currentVersion
                              ? "bg-slate-100 text-slate-600"
                              : "bg-amber-100 text-amber-900 border border-amber-200"
                          }`}
                        >
                          锁定快照: v{cit.lockedVersion}
                        </span>
                      </div>
                    ),
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Inspector Footer Actions */}
          <div className="p-4 border-t border-slate-200 bg-white space-y-2 flex-shrink-0">
            <button
              type="button"
              onClick={() => setModal("replace")}
              className="w-full h-8 px-3 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">
                published_with_changes
              </span>
              <span>
                替换此素材 (生成 v{selectedAsset.currentVersion + 1} 版本)
              </span>
            </button>
            <p className="text-[11px] text-slate-400 leading-tight text-center">
              替换为 v{selectedAsset.currentVersion + 1}{" "}
              版本将保留历史发布对旧快照的固定引用，不会破坏既有站点构建与不可变版本。
            </p>

            <button
              type="button"
              onClick={() => void handleDownload()}
              className="w-full h-8 px-3 rounded-md border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px] text-slate-500">
                download
              </span>
              <span>下载精确版本源文件</span>
            </button>

            <div className="pt-1">
              <button
                type="button"
                disabled={!demo}
                title={
                  demo
                    ? undefined
                    : "正式契约没有素材归档操作；旧版本按不可变规则保留"
                }
                onClick={() => {
                  if (!demo) return;
                  setFeedbackMsg(
                    "素材已标记归档（遵循不可变性原则，历史已发布引用持续只读可用）",
                  );
                  setTimeout(() => setFeedbackMsg(null), 4000);
                }}
                className="w-full h-7 text-red-600 hover:bg-red-50 rounded text-xs transition-colors flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <span className="material-symbols-outlined text-[15px]">
                  archive
                </span>
                <span>{demo ? "归档此素材" : "素材归档未开放"}</span>
              </button>
              <p className="text-[10px] text-slate-400 text-center mt-0.5">
                {demo
                  ? "严谨标注: 仅归档，杜绝物理硬删除破坏历史引用"
                  : "正式契约没有素材归档操作；版本不可变，旧引用按精确版本保留。"}
              </p>
            </div>
          </div>
        </aside>
      )}

      {/* Upload New Asset Modal */}
      {modal === "upload" && (
        <OverlayDialog label="上传新素材" onClose={() => setModal(null)}>
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-indigo-600">
                upload_file
              </span>
              上传新素材
            </h3>
            <button
              type="button"
              onClick={() => setModal(null)}
              className="text-slate-400 hover:text-slate-600"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <form onSubmit={handleCreateSubmit} className="p-5 space-y-4 text-xs">
            <div>
              <label className="block text-slate-700 font-medium mb-1">
                源文件 *
              </label>
              <input
                name="file"
                type="file"
                accept="image/*,application/pdf"
                required={!demo}
                className="w-full text-xs border border-slate-200 rounded-md p-1.5"
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                真实模式读取所选文件的精确字节（base64）并提交 createAsset；
                {demo ? "演示模式可留空使用占位字节。" : "不会使用占位内容。"}
              </span>
            </div>
            <div>
              <label className="block text-slate-700 font-medium mb-1">
                素材名称 (包含扩展名) *
              </label>
              <input
                name="name"
                type="text"
                required
                defaultValue="user_workflow_guide.png"
                className="w-full h-8 px-2.5 border border-slate-200 rounded-md outline-none focus:border-indigo-600 font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                媒体类型 (Media Type) *
              </label>
              <select
                name="mediaType"
                defaultValue="image/png"
                className="w-full h-8 px-2 border border-slate-200 rounded-md outline-none focus:border-indigo-600 text-xs"
              >
                <option value="image/png">image/png</option>
                <option value="image/svg+xml">image/svg+xml</option>
                <option value="image/webp">image/webp</option>
                <option value="application/pdf">application/pdf</option>
              </select>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                默认 AltText (全局默认说明)
              </label>
              <input
                name="defaultAltText"
                type="text"
                placeholder="留空为无默认说明"
                defaultValue="业务操作流程步骤图解"
                className="w-full h-8 px-2.5 border border-slate-200 rounded-md outline-none focus:border-indigo-600 text-xs"
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                文档正文引用时可独立覆写此默认值
              </span>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setModal(null)}
                className="h-8 px-3 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 px-4 rounded-md bg-indigo-600 text-white font-medium hover:bg-indigo-700"
              >
                确认上传
              </button>
            </div>
          </form>
        </OverlayDialog>
      )}

      {/* Replace Asset Version Modal */}
      {modal === "replace" && selectedAsset && (
        <OverlayDialog
          label="替换素材生成新版本"
          onClose={() => setModal(null)}
        >
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-indigo-600">
                published_with_changes
              </span>
              替换素材 · 生成 v{selectedAsset.currentVersion + 1} 版本
            </h3>
            <button
              type="button"
              onClick={() => setModal(null)}
              className="text-slate-400 hover:text-slate-600"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <form
            onSubmit={handleReplaceSubmit}
            className="p-5 space-y-4 text-xs"
          >
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 text-xs space-y-1">
              <div className="font-semibold flex items-center gap-1">
                <span className="material-symbols-outlined text-[16px]">
                  lock
                </span>
                版本不可变性规则
              </div>
              <p className="text-[11px] leading-relaxed">
                当前素材已存在 {selectedAsset.currentVersion} 个版本。替换将追加
                新版本 v{selectedAsset.currentVersion + 1}
                。既有文档和已发布站点引用的历史版本保持不变。
              </p>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                替换文件 *
              </label>
              <input
                name="file"
                type="file"
                accept="image/*,application/pdf"
                required={!demo}
                className="w-full text-xs border border-slate-200 rounded-md p-1.5"
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                新版本使用所选文件的精确字节；既有版本保持不变。
              </span>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                替换文件名
              </label>
              <input
                type="text"
                readOnly
                value={selectedAsset.name}
                className="w-full h-8 px-2.5 bg-slate-50 border border-slate-200 rounded-md font-mono text-xs text-slate-600"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                媒体类型
              </label>
              <select
                name="mediaType"
                defaultValue={selectedAsset.mediaType ?? "image/png"}
                className="w-full h-8 px-2 border border-slate-200 rounded-md outline-none focus:border-indigo-600 text-xs"
              >
                <option value="image/png">image/png</option>
                <option value="image/svg+xml">image/svg+xml</option>
                <option value="image/webp">image/webp</option>
              </select>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setModal(null)}
                className="h-8 px-3 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 px-4 rounded-md bg-indigo-600 text-white font-medium hover:bg-indigo-700"
              >
                生成 v{selectedAsset.currentVersion + 1}
              </button>
            </div>
          </form>
        </OverlayDialog>
      )}

      {/* Edit Default AltText Modal */}
      {modal === "edit_alt" && selectedAsset && (
        <OverlayDialog label="编辑默认替代文本" onClose={() => setModal(null)}>
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-indigo-600">
                edit_note
              </span>
              编辑素材默认元数据
            </h3>
            <button
              type="button"
              onClick={() => setModal(null)}
              className="text-slate-400 hover:text-slate-600"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <form
            onSubmit={handleEditAltSubmit}
            className="p-5 space-y-4 text-xs"
          >
            <div>
              <label className="block text-slate-700 font-medium mb-1">
                素材名称
              </label>
              <input
                name="name"
                type="text"
                required
                defaultValue={selectedAsset.name}
                className="w-full h-8 px-2.5 border border-slate-200 rounded-md outline-none focus:border-indigo-600 font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                默认 AltText (替代文本)
              </label>
              <textarea
                name="defaultAltText"
                rows={3}
                defaultValue={selectedAsset.defaultAltText}
                className="w-full p-2.5 border border-slate-200 rounded-md outline-none focus:border-indigo-600 text-xs leading-relaxed"
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                注意：修改素材库默认 AltText 不会重写已在文档节点中自定义覆写的
                AltText。
              </span>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setModal(null)}
                className="h-8 px-3 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 px-4 rounded-md bg-indigo-600 text-white font-medium hover:bg-indigo-700"
              >
                保存更新
              </button>
            </div>
          </form>
        </OverlayDialog>
      )}

      {/* Version History Modal */}
      {modal === "versions" && selectedAsset && (
        <OverlayDialog
          label="版本历史"
          onClose={() => setModal(null)}
          panelClassName="w-full max-w-lg bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-indigo-600">
                history
              </span>
              不可变版本历史 · {selectedAsset.name}
            </h3>
            <button
              type="button"
              onClick={() => setModal(null)}
              className="text-slate-400 hover:text-slate-600"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <div className="p-5 space-y-3 text-xs max-h-96 overflow-y-auto">
            {versionHistory.length === 0 ? (
              <div className="p-3 text-center text-slate-400">
                版本历史加载中或不可用
              </div>
            ) : (
              versionHistory
                .slice()
                .sort((a, b) => b.version - a.version)
                .map((ver) => (
                  <div
                    key={ver.version}
                    className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-800 text-xs">
                        版本 #{ver.version}{" "}
                        {ver.version === selectedAsset.currentVersion && (
                          <span className="text-[10px] bg-indigo-100 text-indigo-700 font-semibold px-1.5 py-0.5 rounded ml-1">
                            当前最新
                          </span>
                        )}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {new Date(ver.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {ver.mediaType} · {(ver.byteSize / 1024).toFixed(1)} KB
                    </div>
                    <div
                      className="text-[10px] text-slate-400 font-mono truncate"
                      title={ver.sha256}
                    >
                      sha256: {ver.sha256}
                    </div>
                  </div>
                ))
            )}
          </div>
          <div className="p-3 bg-slate-50 border-t border-slate-100 flex justify-end">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="h-7 px-3 rounded border border-slate-300 text-xs text-slate-700 hover:bg-slate-100"
            >
              关闭
            </button>
          </div>
        </OverlayDialog>
      )}
      {connectOpen && (
        <CoreConnectDialog
          onClose={() => setConnectOpen(false)}
          onConnect={(next) => {
            connect(next);
            setConnectOpen(false);
          }}
          note="素材列表、上传、替换、AltText 与精确版本读取均走既有 OpenAPI 0.11.0 操作；连接在整个管理端会话共享，其他页面不再重复输入凭证。"
        />
      )}
    </div>
  );
};
