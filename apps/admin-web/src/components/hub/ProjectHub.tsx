import React, { useState, useMemo } from "react";
import type { Organization, Project } from "../../types.ts";
import { ProjectCard } from "./ProjectCard.tsx";
import { ProjectFilterToolbar } from "./ProjectFilterToolbar.tsx";
import { CreateProjectModal } from "./CreateProjectModal.tsx";
import { Icon } from "../common/Icon.tsx";
import { ViewErrorState } from "../common/ListStates.tsx";
import type { ViewError } from "../common/listStates.ts";
import type { ProjectService } from "../../services/projectService.ts";

interface ProjectHubProps {
  currentOrg: Organization;
  projects: Project[];
  loading?: boolean;
  error?: ViewError | null;
  enterError?: ViewError | null;
  demo?: boolean;
  onConnectRequest?: () => void;
  initialSearchTerm?: string;
  initialCreateModalOpen?: boolean;
  onEnterProject: (project: Project) => void;
  onProjectCreated?: (project: Project) => void;
  onRetry?: () => void;
  projectService?: ProjectService;
}

export const ProjectHub: React.FC<ProjectHubProps> = ({
  currentOrg,
  projects,
  loading = false,
  error = null,
  enterError = null,
  demo = true,
  onConnectRequest,
  initialSearchTerm = "",
  initialCreateModalOpen = false,
  onEnterProject,
  onProjectCreated,
  onRetry,
  projectService,
}) => {
  const [searchTerm, setSearchTerm] = useState(initialSearchTerm);
  const [statusFilter, setStatusFilter] = useState("all");
  const [teamFilter, setTeamFilter] = useState("all");
  const [sortBy, setSortBy] = useState(demo ? "updated" : "name");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [createModalOpen, setCreateModalOpen] = useState(
    initialCreateModalOpen,
  );
  const [successToast, setSuccessToast] = useState<string | null>(null);

  React.useEffect(() => {
    setSearchTerm(initialSearchTerm);
  }, [initialSearchTerm]);

  React.useEffect(() => {
    setCreateModalOpen(initialCreateModalOpen);
  }, [initialCreateModalOpen]);

  // 获取所有独立团队
  const teams = useMemo(() => {
    if (!demo) return [];
    const set = new Set<string>();
    projects.forEach((p) => {
      if (p.team) set.add(p.team);
    });
    return Array.from(set);
  }, [projects, demo]);

  // 核心指标统计（仅演示模式有口径；真实 Core 契约不提供这些计数）
  const totalContents = useMemo(
    () =>
      demo ? projects.reduce((acc, p) => acc + (p.contentCount || 0), 0) : null,
    [projects, demo],
  );
  const totalSites = useMemo(
    () =>
      demo ? projects.reduce((acc, p) => acc + (p.sitesCount || 0), 0) : null,
    [projects, demo],
  );
  const totalMembers = useMemo(
    () =>
      demo ? projects.reduce((acc, p) => acc + (p.membersCount || 0), 0) : null,
    [projects, demo],
  );

  // 筛选与排序
  const filteredProjects = useMemo(() => {
    return projects
      .filter((p) => {
        if (statusFilter !== "all" && p.status !== statusFilter) return false;
        if (demo && teamFilter !== "all" && p.team !== teamFilter) return false;
        if (searchTerm.trim()) {
          const term = searchTerm.toLowerCase().trim();
          return (
            p.name.toLowerCase().includes(term) ||
            p.code.toLowerCase().includes(term) ||
            p.description.toLowerCase().includes(term) ||
            (demo &&
              (p.version.toLowerCase().includes(term) ||
                p.team.toLowerCase().includes(term)))
          );
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "name") return a.name.localeCompare(b.name, "zh-CN");
        if (demo && sortBy === "content")
          return b.contentCount - a.contentCount;
        if (demo && sortBy === "sites") return b.sitesCount - a.sitesCount;
        return 0; // 默认最近更新排序（演示模式）／契约顺序（真实模式）
      });
  }, [projects, searchTerm, statusFilter, teamFilter, sortBy, demo]);

  // 最近访问项目（取前 2 个活跃项目）；真实 Core 无访问时间口径，不展示该区块
  const recentProjects = useMemo(() => {
    if (!demo) return [];
    return projects.filter((p) => p.status !== "archived").slice(0, 2);
  }, [projects, demo]);

  const handleCreateSuccess = (newProject: Project) => {
    setSuccessToast(`项目「${newProject.name}」创建成功！`);
    if (onProjectCreated) {
      onProjectCreated(newProject);
    }
    setTimeout(() => {
      setSuccessToast(null);
    }, 4000);
  };

  return (
    <main className="console-page flex-1 flex flex-col min-w-0 overflow-y-auto">
      {/* 顶部提示 Toast */}
      {successToast && (
        <div className="fixed top-14 right-6 z-50 bg-emerald-700 text-white px-4 py-2.5 rounded-lg shadow-lg text-xs font-medium flex items-center space-x-2 animate-in slide-in-from-top-2">
          <Icon name="check_circle" size={16} />
          <span>{successToast}</span>
        </div>
      )}

      {/* Page Header Banner Area */}
      <div className="px-4 pt-4 pb-4 sm:px-6 sm:pt-6 xl:px-8 bg-white border-b border-[var(--console-line)]">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <div className="flex items-center space-x-2 mb-1">
              <h1 className="console-page-title">项目</h1>
            </div>
            <p className="console-muted text-[13px]">{currentOrg.fullName}</p>
          </div>

          <div className="flex items-center space-x-2 shrink-0">
            <button
              onClick={() => setCreateModalOpen(true)}
              className="console-button console-button-primary"
            >
              <Icon name="add" size={16} />
              <span>新建项目</span>
            </button>
          </div>
        </div>

        {/* Global Org Stats */}
        <div className="console-muted mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] tabular-nums">
          <div className="flex items-center space-x-1.5">
            <span>
              <strong className="font-semibold text-slate-800 font-mono">
                {projects.length}
              </strong>{" "}
              个项目
            </span>
          </div>
          <span className="text-slate-300">·</span>
          <div className="flex items-center space-x-1.5">
            <Icon name="menu_book" size={16} className="text-slate-400" />
            <span>
              <strong className="font-semibold text-slate-800 font-mono">
                {totalContents ?? "未提供"}
              </strong>{" "}
              项知识内容
            </span>
          </div>
          <span className="text-slate-300">·</span>
          <div className="flex items-center space-x-1.5">
            <Icon name="public" size={16} className="text-slate-400" />
            <span>
              <strong className="font-semibold text-slate-800 font-mono">
                {totalSites ?? "未提供"}
              </strong>{" "}
              个发布站点
            </span>
          </div>
          <span className="text-slate-300">·</span>
          <div className="flex items-center space-x-1.5">
            <Icon name="groups" size={16} className="text-slate-400" />
            <span>
              <strong className="font-semibold text-slate-800 font-mono">
                {totalMembers ?? "未提供"}
              </strong>{" "}
              位成员
            </span>
          </div>
          {!demo && (
            <span className="console-muted text-xs">
              内容、站点及成员统计暂不可用
            </span>
          )}
        </div>
      </div>

      {/* Main Body Container */}
      <div className="p-4 sm:p-6 xl:px-8 space-y-6 w-full max-w-[1500px]">
        {/* Loading State: Skeleton */}
        {loading && (
          <div
            className="space-y-4"
            role="status"
            aria-label="正在加载项目列表"
          >
            <div className="h-6 w-32 bg-slate-200 rounded"></div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="h-44 bg-white border border-slate-200 rounded-lg p-4"></div>
              <div className="h-44 bg-white border border-slate-200 rounded-lg p-4"></div>
            </div>
          </div>
        )}

        {/* 共享 401/403/网络状态（P2-EXIT S1） */}
        {error && !loading && (
          <ViewErrorState
            error={error}
            title="加载项目列表失败"
            onRetry={onRetry}
            secondary={
              onConnectRequest
                ? { label: "重新登录", onClick: onConnectRequest }
                : undefined
            }
          />
        )}

        {/* 进入项目被拒绝（同形 404 / 403） */}
        {enterError && !loading && (
          <div
            className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 flex items-start gap-2"
            role="alert"
          >
            <Icon name="error" size={16} className="shrink-0 mt-0.5" />
            <span>{enterError.message}</span>
          </div>
        )}

        {/* Normal Content Flow */}
        {!loading && !error && (
          <>
            {/* Empty State: 组织下完全没有项目 */}
            {projects.length === 0 ? (
              <div className="w-full rounded-xl border-2 border-dashed border-slate-200 bg-white p-12 flex flex-col items-center justify-center text-center shadow-xs">
                <div className="w-12 h-12 rounded-full bg-brand-50 text-brand-700 flex items-center justify-center mb-3">
                  <Icon name="folder_open" size={28} />
                </div>
                <h3 className="text-base font-bold text-slate-800">
                  当前组织暂无项目
                </h3>
                <p className="text-xs text-slate-500 mt-1.5 max-w-md leading-relaxed">
                  在「{currentOrg.name}
                  」中创建您的第一个项目，统一管理领域文档、FAQ、API
                  规范以及多端发布渠道。
                </p>
                <button
                  onClick={() => setCreateModalOpen(true)}
                  className="mt-4 console-button console-button-primary"
                >
                  <Icon name="add" size={16} />
                  <span>立即新建项目</span>
                </button>
              </div>
            ) : (
              <>
                {/* Recent Projects Section */}
                {recentProjects.length > 0 && (
                  <div>
                    <div className="flex items-center justify-between mb-2.5">
                      <h2 className="console-section-title flex items-center gap-2">
                        <Icon
                          name="history"
                          size={18}
                          className="text-slate-400"
                        />
                        <span>最近访问</span>
                      </h2>
                      <span className="text-xs text-slate-400">
                        按近期编辑与浏览时间排序
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {recentProjects.map((p) => (
                        <div
                          key={`recent-${p.id}`}
                          onClick={() => onEnterProject(p)}
                          className="console-panel p-4 transition-colors hover:border-slate-300 cursor-pointer group flex items-start justify-between"
                        >
                          <div className="flex items-start space-x-3 min-w-0 flex-1 pr-2">
                            <div className="w-10 h-10 rounded-lg bg-[var(--console-hover)] flex items-center justify-center text-[var(--console-ink)] font-semibold text-sm shrink-0">
                              {p.code}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center space-x-2 flex-wrap">
                                <span className="text-sm font-bold text-slate-900 group-hover:text-brand-700 transition-colors">
                                  {p.name}
                                </span>
                                <span className="console-count">
                                  {p.version}
                                </span>
                              </div>
                              <p className="text-xs text-slate-500 line-clamp-1 mt-1">
                                {p.description}
                              </p>
                              <div className="flex items-center space-x-2 console-muted text-xs mt-2 flex-wrap">
                                <span className="font-mono">
                                  {p.contentCount} 项内容
                                </span>
                                <span>·</span>
                                <span className="font-mono">
                                  {p.sitesCount} 个站点
                                </span>
                                <span>·</span>
                                <span className="text-slate-400">
                                  {p.lastVisited}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center shrink-0 ml-2">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                onEnterProject(p);
                              }}
                              className="console-button"
                            >
                              <span>进入项目</span>
                              <Icon name="arrow_forward" size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Filter & View Toolbar */}
                <ProjectFilterToolbar
                  searchTerm={searchTerm}
                  onSearchChange={setSearchTerm}
                  statusFilter={statusFilter}
                  onStatusFilterChange={setStatusFilter}
                  teamFilter={teamFilter}
                  onTeamFilterChange={setTeamFilter}
                  sortBy={sortBy}
                  onSortByChange={setSortBy}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                  teams={teams}
                  metricsAvailable={demo}
                />

                {/* All Projects Cards Section */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h2 className="console-section-title flex items-center gap-2">
                      <span>全部项目</span>
                      <span className="console-count">
                        {filteredProjects.length}
                      </span>
                    </h2>
                  </div>

                  {filteredProjects.length === 0 ? (
                    <div className="w-full rounded-xl border-2 border-dashed border-slate-200 bg-white p-8 flex flex-col items-center justify-center text-center">
                      <Icon
                        name="search_off"
                        size={36}
                        className="text-slate-300 mb-2"
                      />
                      <h3 className="text-sm font-semibold text-slate-700">
                        未找到符合条件的项目
                      </h3>
                      <p className="text-xs text-slate-400 mt-1 max-w-sm">
                        当前筛选条件未匹配到任何项目。您可以尝试清除关键词或重置筛选状态。
                      </p>
                      <button
                        onClick={() => {
                          setSearchTerm("");
                          setStatusFilter("all");
                          setTeamFilter("all");
                        }}
                        className="console-button mt-4"
                      >
                        重置所有筛选
                      </button>
                    </div>
                  ) : viewMode === "grid" ? (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {filteredProjects.map((p) => (
                        <ProjectCard
                          key={p.id}
                          project={p}
                          viewMode="grid"
                          onEnterProject={onEnterProject}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredProjects.map((p) => (
                        <ProjectCard
                          key={p.id}
                          project={p}
                          viewMode="list"
                          onEnterProject={onEnterProject}
                        />
                      ))}
                    </div>
                  )}
                </div>

                {/* Template Initialization Callout */}
                <div className="border border-slate-200 rounded-lg p-4 bg-slate-100/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div className="flex items-center space-x-3">
                    <div className="w-9 h-9 rounded-lg bg-brand-50 border border-brand-200/80 flex items-center justify-center text-brand-700 shrink-0">
                      <Icon name="auto_stories" size={20} />
                    </div>
                    <div>
                      <div className="flex items-center space-x-2 flex-wrap">
                        <span className="text-xs font-bold text-slate-800">
                          从空白模板开始
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-xs text-slate-500">
                          快速初始化项目结构
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        模板为新项目提供初始结构
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setCreateModalOpen(true)}
                    className="console-button"
                  >
                    初始化新项目
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* Create Project Modal */}
      <CreateProjectModal
        currentOrg={currentOrg}
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        projectService={projectService}
        onSuccess={handleCreateSuccess}
      />
    </main>
  );
};
