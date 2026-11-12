import React, { useState, useEffect, useMemo, useRef } from "react";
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
import { UiSelect } from "../common/Select.tsx";
import { Icon } from "../common/Icon.tsx";

import { AssetCleanupControl } from "./AssetCleanupControl.tsx";
import { AssetPreview } from "./AssetPreview.tsx";
import { base64ToBlob } from "./assetPreview.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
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
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      assetService ??
      (demoMode
        ? new FixtureAssetService()
        : new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [assetService, demoMode],
  );
  const [service, setService] = useState<AssetService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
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
  const [inspectorOpen, setInspectorOpen] = useState(
    () =>
      typeof window === "undefined" ||
      window.matchMedia("(min-width: 1280px)").matches,
  );
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1280px)");
    const resize = () => setInspectorOpen(desktop.matches);
    desktop.addEventListener("change", resize);
    return () => desktop.removeEventListener("change", resize);
  }, []);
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

  // Upload modal reactive fields (auto-derived from selected file)
  const [createFileName, setCreateFileName] = useState("");
  const [createMediaType, setCreateMediaType] = useState("image/png");
  const [createAltText, setCreateAltText] = useState("");

  const handleFileSelect = (file: File | undefined) => {
    if (!file) return;
    setCreateFileName(file.name);

    let detectedType = file.type;
    const lowerName = file.name.toLowerCase();
    if (!detectedType || detectedType === "application/octet-stream") {
      if (lowerName.endsWith(".svg")) detectedType = "image/svg+xml";
      else if (lowerName.endsWith(".png")) detectedType = "image/png";
      else if (lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg"))
        detectedType = "image/jpeg";
      else if (lowerName.endsWith(".webp")) detectedType = "image/webp";
      else if (lowerName.endsWith(".pdf")) detectedType = "application/pdf";
    }

    if (
      detectedType === "image/svg+xml" ||
      detectedType === "image/png" ||
      detectedType === "image/jpeg" ||
      detectedType === "image/webp" ||
      detectedType === "application/pdf"
    ) {
      setCreateMediaType(detectedType);
    }

    const nameWithoutExt = file.name.replace(/\.[^/.]+$/, "");
    if (!createAltText) {
      setCreateAltText(nameWithoutExt);
    }
  };

  useEffect(() => {
    if (modal === "upload") {
      setCreateFileName("");
      setCreateMediaType("image/png");
      setCreateAltText("");
    }
  }, [modal]);

  // Ignore superseded list requests when cleanup and filters refresh together.
  const listRequest = useRef(0);
  const loadAssets = React.useCallback(async () => {
    const request = ++listRequest.current;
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
      if (request !== listRequest.current) return;
      setAssets(res.items);
      setTotalCount(res.totalCount);
      setSelectedAssetId((id) =>
        res.items.some((asset) => asset.assetId === id)
          ? id
          : (res.items[0]?.assetId ?? null),
      );
      setPage((page) =>
        Math.min(page, Math.max(1, Math.ceil(res.items.length / pageSize))),
      );
    } catch (e) {
      if (request !== listRequest.current) return;
      setError(
        viewErrorFrom(e instanceof Error ? e : new Error("获取素材列表失败")),
      );
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [currentProject.id, search, typeFilter, usageFilter, sortBy, service]);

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
      // 与预览共用同一条 base64→Blob 字节转换（P2-T016）。
      const url = URL.createObjectURL(
        base64ToBlob(content.content, content.mediaType),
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
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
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
            <div className="flex flex-wrap justify-end items-center gap-2">
              {service instanceof HttpAssetService &&
                currentProject.role === "administrator" && (
                  <AssetCleanupControl
                    key={currentProject.id}
                    projectId={currentProject.id}
                    archived={currentProject.status === "archived"}
                    service={service}
                    onLibraryChanged={loadAssets}
                  />
                )}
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
              <div className="w-44">
                <UiSelect
                  aria-label="素材类型过滤"
                  value={typeFilter}
                  onChange={(val) => setTypeFilter(val)}
                  options={[
                    {
                      value: "all",
                      label: "全部类型 (图片, SVG, 架构图, PDF)",
                    },
                    { value: "png", label: "PNG 图片" },
                    { value: "svg", label: "SVG 矢量图" },
                    { value: "image", label: "所有图片" },
                  ]}
                />
              </div>

              <div className="w-40">
                <UiSelect
                  aria-label="使用状态过滤"
                  value={usageFilter}
                  disabled={!capabilities.usageFilter}
                  onChange={(val) => setUsageFilter(val as any)}
                  options={[
                    {
                      value: "all",
                      label: capabilities.usageFilter
                        ? "使用状态 (全部)"
                        : "使用状态 (未提供)",
                    },
                    { value: "used", label: "引用中" },
                    { value: "unused", label: "未引用" },
                  ]}
                />
              </div>

              <div className="w-36">
                <UiSelect
                  aria-label="排序方式"
                  value={sortBy}
                  onChange={(val) => setSortBy(val as any)}
                  options={[
                    {
                      value: "updated",
                      label: capabilities.updatedAt
                        ? "最新更新"
                        : "最新更新 (默认)",
                      disabled: !capabilities.updatedAt,
                    },
                    { value: "name", label: "文件名 A-Z" },
                    {
                      value: "citations",
                      label: "引用数降序",
                      disabled: !capabilities.citations,
                    },
                  ]}
                />
              </div>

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
                label: "重新登录",
                onClick: () => (window.location.hash = "#/login"),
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
                const ext =
                  asset.name.split(".").pop()?.toUpperCase() ||
                  asset.mediaType?.split("/")[1]?.toUpperCase() ||
                  "FILE";
                const sizeText = asset.byteSize
                  ? `${(asset.byteSize / 1024).toFixed(0)} KB`
                  : capabilities.byteSize
                    ? "1.2 MB"
                    : null;
                const meaningfulTags = (asset.tags ?? []).filter(
                  (t) => t !== "素材",
                );

                return (
                  <div
                    key={asset.assetId}
                    onClick={() => {
                      setSelectedAssetId(asset.assetId);
                      setInspectorOpen(true);
                    }}
                    className={`group relative bg-white rounded-lg overflow-hidden transition-all cursor-pointer ${
                      isSelected
                        ? "border-2 border-brand-600 shadow-md ring-2 ring-brand-500/20"
                        : "border border-slate-200 hover:border-slate-300 hover:shadow-sm"
                    }`}
                  >
                    {/* Top badging & selection state */}
                    <div className="absolute top-2 left-2 right-2 z-10 flex items-center justify-between pointer-events-none">
                      <span className="h-5 px-1.5 bg-white/90 backdrop-blur-xs border border-slate-200/80 text-slate-700 rounded text-[10px] font-semibold tracking-wide flex items-center shadow-xs">
                        v{asset.currentVersion}
                      </span>
                      {isSelected ? (
                        <span className="w-5 h-5 rounded-full bg-brand-600 text-white flex items-center justify-center shadow-xs">
                          <Icon name="check" size={13} />
                        </span>
                      ) : (
                        <span className="w-5 h-5 rounded-full border border-slate-300 bg-white/70 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center shadow-xs" />
                      )}
                    </div>

                    {/* Thumbnail preview — clean subtle background */}
                    <div className="h-36 w-full bg-slate-50 border-b border-slate-100 flex items-center justify-center p-3 overflow-hidden relative">
                      <AssetPreview
                        assetId={asset.assetId}
                        version={asset.currentVersion}
                        mediaTypeHint={asset.mediaType}
                        alt={asset.defaultAltText || asset.name}
                        load={() =>
                          service.getAssetVersionContent(
                            asset.assetId,
                            asset.currentVersion,
                          )
                        }
                        iconClassName="text-slate-400"
                        iconSize={36}
                      />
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
                      {meaningfulTags.length > 0 && (
                        <div className="flex items-center gap-1.5 mb-2">
                          {meaningfulTags.map((tag) => (
                            <span
                              key={tag}
                              className="px-1.5 py-0.2 bg-slate-100 text-slate-600 rounded text-[10px]"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] text-slate-400">
                        <span className="font-mono flex items-center gap-1.5">
                          <span className="text-slate-600 font-medium">
                            {ext}
                          </span>
                          {sizeText && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span>{sizeText}</span>
                            </>
                          )}
                          {asset.dimensions && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span>{asset.dimensions}</span>
                            </>
                          )}
                        </span>
                        {capabilities.citations && citCount > 0 ? (
                          <span className="font-medium text-brand-600">
                            引用 {citCount}
                          </span>
                        ) : null}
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
            {/* Preview — real current-version bytes (P2-T016) */}
            <div className="relative rounded border border-slate-200 overflow-hidden bg-slate-900 group">
              <div className="w-full h-40 flex items-center justify-center text-slate-400">
                <AssetPreview
                  assetId={selectedAsset.assetId}
                  version={selectedAsset.currentVersion}
                  mediaTypeHint={
                    selectedAsset.mediaType ?? versionMeta?.mediaType
                  }
                  alt={selectedAsset.defaultAltText || selectedAsset.name}
                  load={() =>
                    service.getAssetVersionContent(
                      selectedAsset.assetId,
                      selectedAsset.currentVersion,
                    )
                  }
                  iconClassName="text-indigo-300"
                  iconSize={54}
                />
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
                onChange={(e) => handleFileSelect(e.target.files?.[0])}
                className="w-full text-xs border border-slate-200 rounded-md p-1.5"
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                选择文件后自动解析文件名与媒体类型；亦可在下方手动调整。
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
                value={createFileName}
                placeholder="选择文件自动填入，如 logo.svg"
                onChange={(e) => setCreateFileName(e.target.value)}
                className="w-full h-8 px-2.5 border border-slate-200 rounded-md outline-none focus:border-indigo-600 font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                媒体类型 (Media Type) *
              </label>
              <UiSelect
                name="mediaType"
                value={createMediaType}
                onChange={(val) => setCreateMediaType(val)}
                options={[
                  { value: "image/png", label: "image/png" },
                  { value: "image/svg+xml", label: "image/svg+xml" },
                  { value: "image/jpeg", label: "image/jpeg" },
                  { value: "image/webp", label: "image/webp" },
                  { value: "application/pdf", label: "application/pdf" },
                ]}
              />
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                默认 AltText (全局默认说明)
              </label>
              <input
                name="defaultAltText"
                type="text"
                placeholder="留空为无默认说明"
                value={createAltText}
                onChange={(e) => setCreateAltText(e.target.value)}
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
              <UiSelect
                name="mediaType"
                defaultValue={selectedAsset.mediaType ?? "image/png"}
                options={[
                  { value: "image/png", label: "image/png" },
                  { value: "image/svg+xml", label: "image/svg+xml" },
                  { value: "image/webp", label: "image/webp" },
                ]}
              />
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
    </div>
  );
};
