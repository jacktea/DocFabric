import React, { useState, useEffect, useMemo } from "react";
import type { Project, SpaceItem } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { UiSelect } from "../common/Select.tsx";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewNoResults,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  DefaultSpaceService,
  HttpSpaceService,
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
  /** ?demo=fixture keeps the T004 offline journey; default is real Core. */
  demo?: boolean;
}

export const SpaceListView: React.FC<SpaceListViewProps> = ({
  currentProject,
  onSelectSpace,
  spaceService: injectedService,
  demo = false,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      injectedService ??
      (demoMode
        ? new DefaultSpaceService()
        : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedService, demoMode],
  );
  const [service, setService] = useState<SpaceService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const contractMode = !service.demo;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [summary, setSummary] = useState<{
    totalSpaces: number;
    activeSpaces: number;
    archivedSpaces: number;
    totalCollections: number;
    totalDocs: number;
    docsAvailable: boolean;
    collectionsAvailable: boolean;
  }>({
    totalSpaces: 0,
    activeSpaces: 0,
    archivedSpaces: 0,
    totalCollections: 0,
    totalDocs: 0,
    docsAvailable: true,
    collectionsAvailable: true,
  });

  // 筛选与排序状态
  const [search, setSearch] = useState("");
  const [audienceFilter, setAudienceFilter] = useState("all");
  const [ownerFilter, setOwnerFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<
    "active" | "archived" | "all"
  >("all");
  const [sortBy, setSortBy] = useState<"updated" | "name" | "docs" | "created">(
    demo ? "updated" : "name",
  );

  // 当前选中高亮行（对应右侧 Inspector 检查器）
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  // <1280 时检查器为抽屉形态（状态矩阵"1024检查器抽屉"）；行点击打开，可显式关闭
  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState(false);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1280px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setInspectorDrawerOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  // 新建弹窗
  const [createModalOpen, setCreateModalOpen] = useState(false);

  // 刷新加载列表
  const loadData = async (background = false) => {
    try {
      if (!background) setLoading(true);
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
      setSummary({
        ...res.summary,
        docsAvailable: res.summary.docsAvailable ?? true,
        collectionsAvailable: res.summary.collectionsAvailable ?? true,
      });
      if (
        res.spaces.length > 0 &&
        (!selectedSpaceId || !res.spaces.some((s) => s.id === selectedSpaceId))
      ) {
        setSelectedSpaceId(res.spaces[0].id);
      }
    } catch (err) {
      setError(viewErrorFrom(err));
    } finally {
      if (!background) setLoading(false);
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
    service,
  ]);

  const canCreate =
    currentProject.status === "active" &&
    (!contractMode || currentProject.role === "administrator");
  const metadataSupported = !contractMode
    ? true
    : spaces.length
      ? spaces[0].slug !== undefined
      : undefined;
  const handleCreateSpace = async (input: CreateSpaceInput, key: string) => {
    const created = await service.createSpace(currentProject.id, input, key);
    await loadData(true);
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
    setSortBy(demo ? "updated" : "name");
  };

  return (
    <div className="console-page console-management flex-1 flex h-full overflow-hidden">
      {/* 主体工作区：画布卡片流列表 + 右侧 Inspector */}
      <div className="flex-1 flex min-w-0 overflow-hidden">
        {/* 左侧表格列表区域 */}
        <main className="flex-1 min-w-0 overflow-y-auto">
          <div className="console-container">
            <div className="console-management-header">
              <div>
                <h1 className="console-page-title break-words">知识空间</h1>
                <p className="console-management-copy">
                  组织 {currentProject.name}{" "}
                  项目内不同领域的文档结构、集合体系与默认分类。多端发布站点按需从各空间引用已批准的文档实体。
                </p>
              </div>

              {canCreate && (
                <button
                  type="button"
                  onClick={() => setCreateModalOpen(true)}
                  className="console-button console-button-primary"
                >
                  <Icon name="add" size={16} />
                  新建知识空间
                </button>
              )}
            </div>

            {/* 统计与筛选工具栏卡片 */}
            <section className="console-panel p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-[var(--console-line)]">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-[var(--console-secondary)] tabular-nums">
                  <div className="flex items-center gap-1.5">
                    <Icon
                      name="hub"
                      size={16}
                      className="text-[var(--console-accent)]"
                    />
                    <span className="font-semibold text-[var(--console-ink)]">
                      {summary.totalSpaces}
                    </span>{" "}
                    个知识空间
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Icon
                      name="collections"
                      size={16}
                      className="console-muted"
                    />
                    <span className="font-semibold text-[var(--console-ink)]">
                      {summary.collectionsAvailable === false
                        ? "未提供"
                        : summary.totalCollections}
                    </span>{" "}
                    个集合
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Icon
                      name="description"
                      size={16}
                      className="console-muted"
                    />
                    <span className="font-semibold text-[var(--console-ink)]">
                      {summary.docsAvailable === false
                        ? "未提供"
                        : summary.totalDocs}
                    </span>{" "}
                    篇文档
                  </div>
                  <div className="flex items-center gap-1.5 text-[var(--console-secondary)] bg-[var(--console-hover)] px-2 py-0.5 rounded-md text-[11px]">
                    <Icon
                      name="domain_verification"
                      size={14}
                      className="text-[var(--console-accent)]"
                    />
                    <span>严格归属：1篇文档仅属1个空间</span>
                  </div>
                  {contractMode && (
                    <div className="text-[11px] text-[var(--console-muted)]">
                      统计来自既有契约读取（listSpaces/listCollections/listProjectDocuments）；
                      契约未提供的描述、默认值、负责人等字段显示为未提供。
                    </div>
                  )}
                </div>

                <div className="text-xs text-[var(--console-muted)] flex items-center gap-1">
                  <Icon name="info" size={14} />
                  <span>
                    知识空间仅容纳文档。FAQ 与 API 契约由项目独立维护。
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[min(100%,320px)]">
                  {/* 搜索框 */}
                  <div className="relative w-64 max-w-full">
                    <span className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none console-muted">
                      <Icon name="search" size={16} />
                    </span>
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      aria-label="搜索知识空间"
                      placeholder="搜索空间名称、标识或描述"
                      className="console-input w-full pl-8 pr-8"
                    />
                    {search && (
                      <button
                        type="button"
                        onClick={() => setSearch("")}
                        className="absolute inset-y-0 right-0 pr-2 flex items-center console-muted hover:text-[var(--console-ink)]"
                      >
                        <Icon name="close" size={14} />
                      </button>
                    )}
                  </div>

                  {/* 受众过滤 */}
                  <div className="w-40">
                    <UiSelect
                      value={audienceFilter}
                      disabled={contractMode}
                      onChange={(val) => setAudienceFilter(val)}
                      options={[
                        {
                          value: "all",
                          label: contractMode
                            ? "受众: 未提供（契约无受众字段）"
                            : "默认受众: 全部",
                        },
                        { value: "public", label: "Public" },
                        { value: "customer", label: "Customer" },
                        { value: "internal", label: "Internal" },
                        { value: "partner", label: "Partner" },
                        { value: "private", label: "Private" },
                      ]}
                    />
                  </div>

                  {/* 负责人过滤 */}
                  <div className="w-40">
                    <UiSelect
                      value={ownerFilter}
                      disabled={contractMode}
                      onChange={(val) => setOwnerFilter(val)}
                      options={[
                        {
                          value: "all",
                          label: contractMode
                            ? "负责人筛选不可用"
                            : "负责人: 全部",
                        },
                        { value: "产品知识团队", label: "产品知识团队" },
                        { value: "API 团队", label: "API 团队" },
                        { value: "研发效能团队", label: "研发效能团队" },
                        { value: "运维团队", label: "运维团队" },
                      ]}
                    />
                  </div>

                  {/* 状态过滤 */}
                  <div className="w-32">
                    <UiSelect
                      value={statusFilter}
                      onChange={(val) =>
                        setStatusFilter(val as "active" | "archived" | "all")
                      }
                      options={[
                        { value: "all", label: "状态: 全部" },
                        { value: "active", label: "正常" },
                        { value: "archived", label: "已归档" },
                      ]}
                    />
                  </div>
                </div>

                {/* 排序 */}
                <div className="flex items-center gap-2 text-xs">
                  <span className="console-muted">排序:</span>
                  <div className="w-40">
                    <UiSelect
                      value={sortBy}
                      onChange={(val) =>
                        setSortBy(
                          val as "updated" | "name" | "docs" | "created",
                        )
                      }
                      options={[
                        {
                          value: "updated",
                          label: `最近更新${contractMode ? "（未提供）" : ""}`,
                          disabled: contractMode,
                        },
                        { value: "name", label: "名称 (A-Z)" },
                        {
                          value: "docs",
                          label: `文档规模 (多到少)${contractMode ? "（未提供）" : ""}`,
                          disabled: contractMode,
                        },
                        {
                          value: "created",
                          label: `创建时间${contractMode ? "（未提供）" : ""}`,
                          disabled: contractMode,
                        },
                      ]}
                    />
                  </div>
                </div>
              </div>
            </section>

            {loading ? (
              <ViewSkeleton variant="compact" label="正在载入知识空间列表..." />
            ) : error ? (
              <ViewErrorState
                error={error}
                title="载入知识空间遇到错误"
                onRetry={loadData}
                secondary={{
                  label: "重新登录",
                  onClick: () => (window.location.hash = "#/login"),
                }}
              />
            ) : spaces.length === 0 ? (
              // 空状态机覆盖：筛选无结果与首次空数据互斥
              search ||
              audienceFilter !== "all" ||
              ownerFilter !== "all" ||
              statusFilter !== "all" ? (
                <div className="console-panel">
                  <ViewNoResults
                    title="未找到匹配的知识空间"
                    hint="没有空间符合当前筛选与搜索条件"
                    onReset={handleResetFilters}
                    resetLabel="重置筛选条件"
                  />
                </div>
              ) : (
                <div className="console-panel">
                  <ViewEmptyState
                    icon="folder_open"
                    title="暂无知识空间"
                    hint="创建首个知识空间，开启项目内容结构化管理"
                    primary={
                      canCreate
                        ? {
                            label: "新建知识空间",
                            onClick: () => setCreateModalOpen(true),
                          }
                        : undefined
                    }
                  />
                </div>
              )
            ) : (
              <div className="console-panel overflow-hidden">
                <div
                  className="console-management-table"
                  role="region"
                  aria-label="知识空间表格"
                  tabIndex={0}
                >
                  <table className="w-full min-w-[960px] text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--console-line)] text-xs font-medium">
                        <th className="py-2.5 px-4">空间名称</th>
                        <th className="py-2.5 px-4">文档规模</th>
                        <th className="py-2.5 px-4">集合数</th>
                        <th className="py-2.5 px-4">默认语言</th>
                        <th className="py-2.5 px-4">默认受众</th>
                        <th className="py-2.5 px-4">负责人</th>
                        <th className="py-2.5 px-4">状态</th>
                        <th className="py-2.5 px-4 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--console-line)] text-xs">
                      {spaces.map((s) => {
                        const isSelected = s.id === selectedSpaceId;
                        const isArchived = s.lifecycle === "archived";
                        const openInspector = () => {
                          setSelectedSpaceId(s.id);
                          setInspectorDrawerOpen(
                            !window.matchMedia("(min-width: 1280px)").matches,
                          );
                        };

                        return (
                          <tr
                            key={s.id}
                            onClick={openInspector}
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
                                    <button
                                      type="button"
                                      aria-pressed={isSelected}
                                      className="text-left font-semibold text-slate-900 truncate hover:text-brand-700"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        openInspector();
                                      }}
                                    >
                                      {s.name}
                                    </button>
                                  </div>
                                  <p className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
                                    {s.description || "暂无描述"}
                                  </p>
                                </div>
                              </div>
                            </td>

                            {/* 文档规模 */}
                            <td className="py-3.5 px-4 font-medium text-slate-700">
                              {s.docCount === undefined
                                ? "未提供"
                                : `${s.docCount} 篇`}
                            </td>

                            {/* 集合数 */}
                            <td className="py-3.5 px-4 text-slate-600">
                              {s.collectionCount === undefined
                                ? "未提供"
                                : `${s.collectionCount} 个集合`}
                            </td>

                            {/* 默认语言 */}
                            <td className="py-3.5 px-4 text-slate-600 font-mono text-[11px]">
                              {s.defaultLocale ??
                                (s.defaultLocale === null ? "跟随项目" : "—")}
                            </td>

                            {/* 默认受众 */}
                            <td className="py-3.5 px-4">
                              <span className="console-muted">
                                {s.defaultAudience === undefined
                                  ? "未提供"
                                  : s.defaultAudience.charAt(0).toUpperCase() +
                                    s.defaultAudience.slice(1)}
                              </span>
                            </td>

                            {/* 负责人 */}
                            <td className="py-3.5 px-4">
                              {s.ownerTeam === undefined &&
                              s.ownerName === undefined ? (
                                <span className="text-slate-400">
                                  {s.ownerTeamId || s.ownerUserId
                                    ? "已指定"
                                    : "未指定"}
                                </span>
                              ) : (
                                <div className="flex items-center gap-1.5">
                                  <div className="w-5 h-5 rounded-full bg-slate-200 text-slate-600 flex items-center justify-center text-[10px] font-semibold">
                                    {s.ownerName ? s.ownerName.charAt(0) : "负"}
                                  </div>
                                  <span className="text-slate-700">
                                    {s.ownerTeam}{" "}
                                    {s.ownerName ? `(${s.ownerName})` : ""}
                                  </span>
                                </div>
                              )}
                            </td>

                            {/* 状态 */}
                            <td className="py-3.5 px-4 whitespace-nowrap">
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
                            <td className="py-3.5 px-4 whitespace-nowrap text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectSpace(s.id, "overview");
                                  }}
                                  className="console-button min-h-8 px-2.5 text-xs"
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
                                  className="console-button min-h-8 w-8 p-0 text-[var(--console-muted)]"
                                  title="空间设置"
                                  aria-label="空间设置"
                                >
                                  <Icon name="settings" size={15} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* 表格底部状态栏 */}
                <div className="px-4 py-3 border-t border-[var(--console-line)] text-xs text-[var(--console-muted)] flex flex-wrap items-center justify-between gap-2 tabular-nums">
                  <span>
                    显示 1–{spaces.length} / 共 {summary.totalSpaces} 个空间 ·
                    每页 10 项
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled
                      className="console-button min-h-7 px-2.5 text-xs"
                    >
                      上一页
                    </button>
                    <span className="min-w-7 h-7 px-2 rounded-lg bg-[var(--console-accent)] text-[var(--console-on-accent)] font-medium flex items-center justify-center text-xs">
                      1
                    </span>
                    <button
                      type="button"
                      disabled
                      className="console-button min-h-7 px-2.5 text-xs"
                    >
                      下一页
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </main>

        {/* 右侧选定空间详情检查器 (Inspector，统一 288px / w-72)：≥1280 常驻；<1280 为抽屉（状态矩阵"1024检查器抽屉"） */}
        {selectedSpace && (
          <aside className="console-inspector hidden xl:flex p-5 flex-col justify-between">
            <SpaceInspectorContent
              space={selectedSpace}
              onSelectSpace={onSelectSpace}
            />
          </aside>
        )}
        {selectedSpace && inspectorDrawerOpen && (
          <SpaceInspectorDrawer
            space={selectedSpace}
            onSelectSpace={onSelectSpace}
            onClose={() => setInspectorDrawerOpen(false)}
          />
        )}
      </div>

      {/* 新建空间弹窗 */}
      {createModalOpen && canCreate && (
        <CreateSpaceModal
          key={currentProject.id}
          onClose={() => setCreateModalOpen(false)}
          onSubmit={handleCreateSpace}
          projectId={currentProject.id}
          projectLocale={currentProject.defaultLocale}
          service={service}
          metadataSupported={metadataSupported}
        />
      )}
    </div>
  );
};

/** 检查器内容（桌面常驻与窄屏抽屉共用，P2-T013 只收敛呈现形态不改交互）。 */
function SpaceInspectorContent({
  space,
  onSelectSpace,
}: {
  space: SpaceItem;
  onSelectSpace: (
    spaceId: string,
    initialTab?: "overview" | "structure" | "permissions" | "settings",
  ) => void;
}) {
  return (
    <>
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
                  space.lifecycle === "archived"
                    ? "bg-slate-100 text-slate-600 border-slate-200"
                    : "bg-emerald-50 text-emerald-700 border-emerald-200"
                }`}
              >
                {space.lifecycle === "archived" ? "已归档" : "正常"}
              </span>
            </div>
            <h3 className="text-sm font-bold text-slate-900">{space.name}</h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              {space.description || "暂无空间描述"}
            </p>
          </div>

          <div className="p-3 bg-slate-50 rounded-lg space-y-2.5 text-xs border border-slate-100">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">文档规模</span>
              <span className="font-semibold text-slate-800">
                {space.docCount === undefined
                  ? "未提供"
                  : `${space.docCount} 篇`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">集合体系</span>
              <span className="font-semibold text-slate-800">
                {space.collectionCount === undefined
                  ? "未提供"
                  : `${space.collectionCount} 个集合 (无ACL控制)`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">默认受众分类</span>
              <span className="font-semibold text-brand-700">
                {space.defaultAudience === undefined
                  ? "未提供"
                  : space.defaultAudience.charAt(0).toUpperCase() +
                    space.defaultAudience.slice(1)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">主集合约束</span>
              <span className="text-slate-700">每文档最多 1 个主集合</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">负责人</span>
              <span className="text-slate-800 font-medium">
                {space.ownerTeam === undefined && space.ownerName === undefined
                  ? space.ownerTeamId || space.ownerUserId
                    ? "已指定"
                    : "未指定"
                  : `${space.ownerTeam ?? ""} (${space.ownerName ?? ""})`}
              </span>
            </div>
          </div>

          {/* 发布站点引用关系 */}
          <div>
            <h4 className="text-xs font-semibold text-slate-700 mb-2 flex items-center justify-between">
              <span>发布站点引用关系</span>
              <span className="text-[11px] font-normal text-slate-400">
                {space.sitesCount === undefined
                  ? "未提供"
                  : `${space.sitesCount} 站点引用`}
              </span>
            </h4>
            {space.sites === undefined ? (
              <div className="p-3 bg-slate-50 rounded-lg text-center text-xs text-slate-400 border border-slate-100">
                发布站点信息未开放（Phase 3）
              </div>
            ) : space.sites.length > 0 ? (
              <div className="space-y-1.5">
                {space.sites.map((st) => (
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
      <div className="pt-4 border-t border-[var(--console-line)] space-y-2">
        <button
          type="button"
          onClick={() => onSelectSpace(space.id, "structure")}
          className="console-button console-button-primary w-full text-xs"
        >
          <Icon name="folder_open" size={14} />
          进入空间目录
        </button>
        <button
          type="button"
          onClick={() => onSelectSpace(space.id, "settings")}
          className="console-button w-full text-xs"
        >
          <Icon name="settings" size={14} />
          空间配置
        </button>
      </div>
    </>
  );
}

/** <1280 的检查器抽屉：Esc/遮罩关闭、焦点移入与恢复（共享键盘收敛）。 */
function SpaceInspectorDrawer({
  space,
  onSelectSpace,
  onClose,
}: {
  space: SpaceItem;
  onSelectSpace: (
    spaceId: string,
    initialTab?: "overview" | "structure" | "permissions" | "settings",
  ) => void;
  onClose: () => void;
}) {
  const overlayRef = useDialogAccessibility({ onClose });
  return (
    <div
      className="xl:hidden fixed inset-0 z-40 bg-slate-900/30"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={overlayRef}
        role="dialog"
        aria-modal="true"
        aria-label="空间详情检查器"
        className="console-inspector absolute inset-y-0 right-0 max-w-[85vw] p-5 flex flex-col justify-between shadow-2xl"
      >
        <div className="flex items-center justify-end pb-2">
          <button
            type="button"
            aria-label="关闭检查器"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
        <SpaceInspectorContent space={space} onSelectSpace={onSelectSpace} />
      </aside>
    </div>
  );
}
