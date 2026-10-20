import React, { useState, useEffect, useMemo } from "react";
import type { Project, SpaceItem } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import {
  DefaultSpaceService,
  type SpaceService,
  type SpaceFilterParams,
  type CreateSpaceInput,
} from "../../services/spaceService.ts";
import { CreateSpaceModal } from "./CreateSpaceModal.tsx";

interface SpaceListViewProps {
  currentProject: Project;
  onSelectSpace: (
    spaceId: string,
    initialTab?: "overview" | "structure" | "permissions" | "settings",
  ) => void;
  spaceService?: SpaceService;
}

export const SpaceListView: React.FC<SpaceListViewProps> = ({
  currentProject,
  onSelectSpace,
  spaceService: injectedService,
}) => {
  const service = useMemo(
    () => injectedService ?? new DefaultSpaceService(),
    [injectedService],
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [summary, setSummary] = useState({
    totalSpaces: 0,
    activeSpaces: 0,
    archivedSpaces: 0,
    totalCollections: 0,
    totalDocs: 0,
  });

  // 筛选与排序状态
  const [search, setSearch] = useState("");
  const [audienceFilter, setAudienceFilter] = useState("all");
  const [ownerFilter, setOwnerFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<
    "active" | "archived" | "all"
  >("all");
  const [sortBy, setSortBy] = useState<"updated" | "name" | "docs" | "created">(
    "updated",
  );

  // 当前选中高亮行（对应右侧 Inspector 检查器）
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);

  // 新建弹窗
  const [createModalOpen, setCreateModalOpen] = useState(false);

  // 刷新加载列表
  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const params: SpaceFilterParams = {
        search,
        audience: audienceFilter,
        owner: ownerFilter,
        status: statusFilter,
        sort: sortBy,
      };
      const res = await service.listSpaces(currentProject.id, params);
      setSpaces(res.spaces);
      setSummary(res.summary);
      if (
        res.spaces.length > 0 &&
        (!selectedSpaceId || !res.spaces.some((s) => s.id === selectedSpaceId))
      ) {
        setSelectedSpaceId(res.spaces[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载知识空间失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [
    currentProject.id,
    search,
    audienceFilter,
    ownerFilter,
    statusFilter,
    sortBy,
  ]);

  const handleCreateSpace = async (input: CreateSpaceInput) => {
    const created = await service.createSpace(currentProject.id, input);
    await loadData();
    setSelectedSpaceId(created.id);
  };

  const selectedSpace =
    spaces.find((s) => s.id === selectedSpaceId) ?? spaces[0] ?? null;

  // 重置筛选
  const handleResetFilters = () => {
    setSearch("");
    setAudienceFilter("all");
    setOwnerFilter("all");
    setStatusFilter("all");
    setSortBy("updated");
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-50/50">
      {/* 顶部面包屑与页头 */}
      <header className="px-8 pt-6 pb-4 bg-white border-b border-slate-200/80 shrink-0">
        <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
          <span>智汇科技</span>
          <span>/</span>
          <span className="text-slate-700 font-medium">
            {currentProject.name}
          </span>
          <span>/</span>
          <span className="text-brand-600 font-medium">知识空间</span>
        </div>

        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                知识空间
              </h1>
              <span className="text-xs font-mono font-medium text-slate-400">
                Knowledge Spaces
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-relaxed">
              组织 {currentProject.name}{" "}
              项目内不同领域的文档结构、集合体系与默认分类。多端发布站点按需从各空间引用已批准的文档实体。
            </p>
          </div>

          <button
            type="button"
            onClick={() => setCreateModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-brand-600 hover:bg-brand-700 active:bg-brand-800 text-white rounded-lg text-xs font-medium shadow-sm transition-colors"
          >
            <Icon name="add" size={16} />
            新建知识空间
          </button>
        </div>

        {/* 统计指标与产品不变量提示条 */}
        <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-6 text-xs text-slate-600">
            <div className="flex items-center gap-1.5">
              <Icon name="hub" size={16} className="text-brand-600" />
              <span className="font-semibold text-slate-800">
                {summary.totalSpaces}
              </span>{" "}
              个知识空间
            </div>
            <div className="flex items-center gap-1.5">
              <Icon name="collections" size={16} className="text-slate-400" />
              <span className="font-semibold text-slate-800">
                {summary.totalCollections || 32}
              </span>{" "}
              个集合
            </div>
            <div className="flex items-center gap-1.5">
              <Icon name="description" size={16} className="text-slate-400" />
              <span className="font-semibold text-slate-800">
                {summary.totalDocs || 324}
              </span>{" "}
              篇文档
            </div>
            <div className="flex items-center gap-1.5 text-slate-500 bg-slate-100 px-2 py-0.5 rounded text-[11px]">
              <Icon
                name="domain_verification"
                size={14}
                className="text-emerald-600"
              />
              <span>严格归属：1篇文档仅属1个空间</span>
            </div>
          </div>

          <div className="text-[11px] text-slate-400 flex items-center gap-1">
            <Icon name="info" size={14} />
            <span>知识空间仅容纳文档。FAQ 与 API 契约由项目独立维护。</span>
          </div>
        </div>
      </header>

      {/* 工具栏：搜索、过滤与排序 */}
      <div className="px-8 py-3 bg-white border-b border-slate-200/70 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[320px]">
          {/* 搜索框 */}
          <div className="relative w-64">
            <span className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-slate-400">
              <Icon name="search" size={16} />
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索空间名称、标识或描述..."
              className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500 focus:border-brand-500 transition-colors"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute inset-y-0 right-0 pr-2 flex items-center text-slate-400 hover:text-slate-600"
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>

          {/* 受众过滤 */}
          <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-md px-2 py-1 text-xs">
            <span className="text-slate-400">默认受众:</span>
            <select
              value={audienceFilter}
              onChange={(e) => setAudienceFilter(e.target.value)}
              className="bg-transparent text-slate-700 font-medium focus:outline-none cursor-pointer"
            >
              <option value="all">全部</option>
              <option value="public">Public</option>
              <option value="customer">Customer</option>
              <option value="internal">Internal</option>
              <option value="partner">Partner</option>
              <option value="private">Private</option>
            </select>
          </div>

          {/* 负责人过滤 */}
          <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-md px-2 py-1 text-xs">
            <span className="text-slate-400">负责人:</span>
            <select
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              className="bg-transparent text-slate-700 font-medium focus:outline-none cursor-pointer"
            >
              <option value="all">全部</option>
              <option value="产品知识团队">产品知识团队</option>
              <option value="API 团队">API 团队</option>
              <option value="研发效能团队">研发效能团队</option>
              <option value="运维团队">运维团队</option>
            </select>
          </div>

          {/* 状态过滤 */}
          <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-md px-2 py-1 text-xs">
            <span className="text-slate-400">状态:</span>
            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as "active" | "archived" | "all")
              }
              className="bg-transparent text-slate-700 font-medium focus:outline-none cursor-pointer"
            >
              <option value="all">全部</option>
              <option value="active">正常</option>
              <option value="archived">已归档</option>
            </select>
          </div>
        </div>

        {/* 排序 */}
        <div className="flex items-center gap-2 text-xs">
          <span className="text-slate-400">排序:</span>
          <select
            value={sortBy}
            onChange={(e) =>
              setSortBy(
                e.target.value as "updated" | "name" | "docs" | "created",
              )
            }
            className="bg-slate-50 border border-slate-200 rounded-md px-2 py-1 text-slate-700 font-medium focus:outline-none cursor-pointer"
          >
            <option value="updated">最近更新</option>
            <option value="name">名称 (A-Z)</option>
            <option value="docs">文档规模 (多到少)</option>
            <option value="created">创建时间</option>
          </select>
        </div>
      </div>

      {/* 主体工作区：列表表格 + 右侧 Inspector */}
      <div className="flex-1 flex overflow-hidden">
        {/* 左侧表格列表区域 */}
        <div className="flex-1 overflow-auto p-8">
          {loading ? (
            <div className="w-full bg-white rounded-xl border border-slate-200 p-12 text-center">
              <Icon
                name="refresh"
                size={24}
                className="animate-spin text-brand-600 mx-auto mb-3"
              />
              <p className="text-xs text-slate-500">正在载入知识空间列表...</p>
            </div>
          ) : error ? (
            <div className="w-full bg-white rounded-xl border border-rose-200 p-8 text-center">
              <div className="w-10 h-10 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-3">
                <Icon name="error" size={20} />
              </div>
              <h3 className="text-sm font-semibold text-slate-800">
                载入知识空间遇到错误
              </h3>
              <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                {error}
              </p>
              <button
                type="button"
                onClick={loadData}
                className="mt-4 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md text-xs font-medium transition-colors"
              >
                重试
              </button>
            </div>
          ) : spaces.length === 0 ? (
            // 空状态机覆盖
            <div className="w-full bg-white rounded-xl border border-dashed border-slate-300 p-12 text-center">
              <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
                <Icon name="folder_open" size={24} />
              </div>
              {search ||
              audienceFilter !== "all" ||
              ownerFilter !== "all" ||
              statusFilter !== "all" ? (
                <>
                  <h3 className="text-sm font-semibold text-slate-800">
                    未找到匹配的知识空间
                  </h3>
                  <p className="text-xs text-slate-500 mt-1">
                    没有空间符合当前筛选与搜索条件
                  </p>
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="mt-4 px-3 py-1.5 bg-brand-50 text-brand-700 hover:bg-brand-100 rounded-md text-xs font-medium transition-colors"
                  >
                    重置筛选条件
                  </button>
                </>
              ) : (
                <>
                  <h3 className="text-sm font-semibold text-slate-800">
                    暂无知识空间
                  </h3>
                  <p className="text-xs text-slate-500 mt-1">
                    创建首个知识空间，开启项目内容结构化管理
                  </p>
                  <button
                    type="button"
                    onClick={() => setCreateModalOpen(true)}
                    className="mt-4 px-3.5 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors inline-flex items-center gap-1.5"
                  >
                    <Icon name="add" size={16} />
                    新建知识空间
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">空间名称</th>
                    <th className="py-3 px-4">文档规模</th>
                    <th className="py-3 px-4">集合数</th>
                    <th className="py-3 px-4">默认语言</th>
                    <th className="py-3 px-4">默认受众</th>
                    <th className="py-3 px-4">负责人</th>
                    <th className="py-3 px-4">状态</th>
                    <th className="py-3 px-4 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {spaces.map((s) => {
                    const isSelected = s.id === selectedSpaceId;
                    const isArchived = s.lifecycle === "archived";

                    return (
                      <tr
                        key={s.id}
                        onClick={() => setSelectedSpaceId(s.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? "bg-brand-50/50 hover:bg-brand-50/70"
                            : "hover:bg-slate-50/70"
                        }`}
                      >
                        {/* 空间名称与描述 */}
                        <td className="py-3.5 px-4">
                          <div className="flex items-start gap-3">
                            <div
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                                isArchived
                                  ? "bg-slate-100 text-slate-400 border-slate-200"
                                  : isSelected
                                    ? "bg-brand-600 text-white border-brand-600"
                                    : "bg-slate-100 text-slate-600 border-slate-200"
                              }`}
                            >
                              <Icon
                                name={
                                  s.id === "space-user-guide"
                                    ? "menu_book"
                                    : s.id === "space-dev-knowledge"
                                      ? "terminal"
                                      : s.id === "space-internal-rd"
                                        ? "account_tree"
                                        : "settings_suggest"
                                }
                                size={18}
                              />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-slate-900 truncate">
                                  {s.name}
                                </span>
                                {isSelected && (
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-mono bg-brand-100 text-brand-700 border border-brand-200">
                                    SELECTED
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
                                {s.description || "暂无描述"}
                              </p>
                            </div>
                          </div>
                        </td>

                        {/* 文档规模 */}
                        <td className="py-3.5 px-4 font-medium text-slate-700">
                          {s.docCount ?? 0} 篇
                        </td>

                        {/* 集合数 */}
                        <td className="py-3.5 px-4 text-slate-600">
                          {s.collectionCount ?? 0} 个集合
                        </td>

                        {/* 默认语言 */}
                        <td className="py-3.5 px-4 text-slate-600 font-mono text-[11px]">
                          {s.defaultLocale === "en-US"
                            ? "English (en-US)"
                            : "简体中文 (zh-CN)"}
                        </td>

                        {/* 默认受众 */}
                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${
                              s.defaultAudience === "public"
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : s.defaultAudience === "internal"
                                  ? "bg-amber-50 text-amber-700 border-amber-200"
                                  : "bg-indigo-50 text-indigo-700 border-indigo-200"
                            }`}
                          >
                            {s.defaultAudience
                              ? s.defaultAudience.charAt(0).toUpperCase() +
                                s.defaultAudience.slice(1)
                              : "Customer"}
                          </span>
                        </td>

                        {/* 负责人 */}
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-1.5">
                            <div className="w-5 h-5 rounded-full bg-slate-200 text-slate-600 flex items-center justify-center text-[10px] font-semibold">
                              {s.ownerName ? s.ownerName.charAt(0) : "负"}
                            </div>
                            <span className="text-slate-700">
                              {s.ownerTeam}{" "}
                              {s.ownerName ? `(${s.ownerName})` : ""}
                            </span>
                          </div>
                        </td>

                        {/* 状态 */}
                        <td className="py-3.5 px-4">
                          {isArchived ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                              已归档
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              正常
                            </span>
                          )}
                        </td>

                        {/* 操作 */}
                        <td className="py-3.5 px-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectSpace(s.id, "overview");
                              }}
                              className="px-2.5 py-1 bg-white hover:bg-brand-50 text-brand-600 hover:text-brand-700 border border-slate-200 hover:border-brand-200 rounded text-xs font-medium transition-colors inline-flex items-center gap-1"
                            >
                              打开空间
                              <Icon name="arrow_forward" size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectSpace(s.id, "settings");
                              }}
                              className="p-1 text-slate-400 hover:text-slate-600 rounded hover:bg-slate-100 transition-colors"
                              title="空间设置"
                            >
                              <Icon name="settings" size={16} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* 表格底部状态栏 */}
              <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 text-xs text-slate-500 flex items-center justify-between">
                <span>
                  显示 1–{spaces.length} / 共 {summary.totalSpaces} 个空间 ·
                  每页 10 项
                </span>
                <div className="flex items-center gap-1">
                  <button
                    disabled
                    className="px-2 py-1 rounded border border-slate-200 bg-white text-slate-400 cursor-not-allowed"
                  >
                    上一页
                  </button>
                  <span className="px-2 py-1 rounded bg-brand-50 text-brand-700 font-semibold border border-brand-200">
                    1
                  </span>
                  <button
                    disabled
                    className="px-2 py-1 rounded border border-slate-200 bg-white text-slate-400 cursor-not-allowed"
                  >
                    下一页
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 右侧选定空间详情检查器 (Inspector) */}
        {selectedSpace && (
          <aside className="w-80 border-l border-slate-200 bg-white p-6 overflow-y-auto shrink-0 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Icon name="info" size={16} className="text-brand-600" />
                  <span>空间详情检查器</span>
                </div>
                <span className="text-[10px] font-mono text-slate-400 uppercase">
                  Inspector
                </span>
              </div>

              {/* 空间基本信息 */}
              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] font-medium text-slate-400">
                      当前选定空间
                    </span>
                    <span
                      className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${
                        selectedSpace.lifecycle === "archived"
                          ? "bg-slate-100 text-slate-600 border-slate-200"
                          : "bg-emerald-50 text-emerald-700 border-emerald-200"
                      }`}
                    >
                      {selectedSpace.lifecycle === "archived"
                        ? "已归档"
                        : "正常"}
                    </span>
                  </div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {selectedSpace.name}
                  </h3>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    {selectedSpace.description || "暂无空间描述"}
                  </p>
                </div>

                <div className="p-3 bg-slate-50 rounded-lg space-y-2.5 text-xs border border-slate-100">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">文档规模</span>
                    <span className="font-semibold text-slate-800">
                      {selectedSpace.docCount ?? 0} 篇
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">集合体系</span>
                    <span className="font-semibold text-slate-800">
                      {selectedSpace.collectionCount ?? 0} 个集合 (无ACL控制)
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">默认受众分类</span>
                    <span className="font-semibold text-brand-700">
                      {selectedSpace.defaultAudience
                        ? selectedSpace.defaultAudience
                            .charAt(0)
                            .toUpperCase() +
                          selectedSpace.defaultAudience.slice(1)
                        : "Customer"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">主集合约束</span>
                    <span className="text-slate-700">
                      每文档最多 1 个主集合
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">负责人</span>
                    <span className="text-slate-800 font-medium">
                      {selectedSpace.ownerTeam} ({selectedSpace.ownerName})
                    </span>
                  </div>
                </div>

                {/* 发布站点引用关系 */}
                <div>
                  <h4 className="text-xs font-semibold text-slate-700 mb-2 flex items-center justify-between">
                    <span>发布站点引用关系</span>
                    <span className="text-[11px] font-normal text-slate-400">
                      {selectedSpace.sitesCount ?? 0} 站点引用
                    </span>
                  </h4>
                  {selectedSpace.sites && selectedSpace.sites.length > 0 ? (
                    <div className="space-y-1.5">
                      {selectedSpace.sites.map((st) => (
                        <div
                          key={st.id}
                          className="flex items-center justify-between p-2 rounded-lg bg-slate-50 border border-slate-200/60 text-xs"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Icon
                              name={
                                st.type === "developer_portal"
                                  ? "terminal"
                                  : "language"
                              }
                              size={14}
                              className="text-slate-400"
                            />
                            <span className="font-medium text-slate-700 truncate">
                              {st.name}
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-500 shrink-0 font-mono">
                            引用 {st.docCount} 篇
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-3 bg-slate-50 rounded-lg text-center text-xs text-slate-400 border border-slate-100">
                      暂无发布站点引用本空间
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 检查器底部快速入口 */}
            <div className="pt-4 border-t border-slate-100 space-y-2">
              <button
                type="button"
                onClick={() => onSelectSpace(selectedSpace.id, "structure")}
                className="w-full py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors flex items-center justify-center gap-1.5"
              >
                <Icon name="folder_open" size={14} />
                进入空间目录
              </button>
              <button
                type="button"
                onClick={() => onSelectSpace(selectedSpace.id, "settings")}
                className="w-full py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5"
              >
                <Icon name="settings" size={14} />
                空间配置
              </button>
            </div>
          </aside>
        )}
      </div>

      {/* 新建空间弹窗 */}
      <CreateSpaceModal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        onSubmit={handleCreateSpace}
        projectId={currentProject.id}
      />
    </div>
  );
};
