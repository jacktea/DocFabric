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
  organizationId?: string;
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
  organizationId = "",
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
    <main className="flex-1 flex flex-col min-w-0 bg-slate-50/50 overflow-y-auto">
      {/* 顶部提示 Toast */}
      {successToast && (
        <div className="fixed top-14 right-6 z-50 bg-emerald-700 text-white px-4 py-2.5 rounded-lg shadow-lg text-xs font-medium flex items-center space-x-2 animate-in slide-in-from-top-2">
          <Icon name="check_circle" size={16} />
          <span>{successToast}</span>
        </div>
      )}

      {/* Page Header Banner Area */}
      <div className="px-6 pt-6 pb-4 bg-white border-b border-slate-200">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <div className="flex items-center space-x-2 mb-1">
              <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                项目
              </h1>
              <span className="px-2 py-0.5 rounded text-[11px] bg-slate-100 text-slate-600 border border-slate-200 font-medium">
                组织中心
              </span>
            </div>
            <p className="text-xs text-slate-500">
              {currentOrg.fullName} · 统一组织下的知识管理与多端发布项目
            </p>
          </div>

          <div className="flex items-center space-x-2 shrink-0">
            <button
              onClick={() => setCreateModalOpen(true)}
              className="h-8 px-3.5 bg-brand-700 hover:bg-brand-800 text-white rounded-md text-xs font-medium flex items-center space-x-1.5 shadow-xs transition-colors cursor-pointer"
            >
              <Icon name="add" size={16} />
              <span>新建项目</span>
            </button>
          </div>
        </div>

        {/* Global Org Stats */}
        <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-4 text-xs text-slate-500">
          <div className="flex items-center space-x-1.5">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-600"></span>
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
            <span className="text-[11px] text-slate-400">
              （契约 0.11.0 未提供内容/站点/成员统计口径）
            </span>
          )}
        </div>
      </div>

      {/* Main Body Container */}
      <div className="p-6 space-y-6 max-w-7xl">
        {/* Loading State: Skeleton */}
        {loading && (
          <div
            className="space-y-4"
            role="status"
            aria-label="正在加载项目列表"
          >
            <div className="h-6 w-32 bg-slate-200 rounded animate-pulse"></div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="h-44 bg-white border border-slate-200 rounded-lg p-4 animate-pulse"></div>
              <div className="h-44 bg-white border border-slate-200 rounded-lg p-4 animate-pulse"></div>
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
                ? { label: "连接 Core API", onClick: onConnectRequest }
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

        {/* 真实模式尚无 Organization ID：不发起伪造请求，明确连接前置 */}
        {!demo && !organizationId && !error && !loading && (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-brand-50 text-brand-700 flex items-center justify-center mb-3">
              <Icon name="hub" size={24} />
            </div>
            <h3 className="text-sm font-bold text-slate-800">
              需要连接 Core API 并指定 Organization ID
            </h3>
            <p className="text-xs text-slate-500 mt-1.5 max-w-xl mx-auto leading-relaxed">
              OpenAPI 0.11.0
              没有组织枚举或身份发现操作，因此项目中心不使用演示组织名：
              请显式输入组织 ID，凭证仅保留在当前页面内存。
            </p>
            <button
              type="button"
              onClick={onConnectRequest}
              className="mt-4 h-8 px-4 bg-brand-700 hover:bg-brand-800 text-white rounded-md text-xs font-medium"
            >
              连接 Core API
            </button>
          </div>
        )}

        {/* Normal Content Flow */}
        {!loading && !error && !(!demo && !organizationId) && (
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
                  className="mt-4 h-8 px-4 bg-brand-700 hover:bg-brand-800 text-white rounded-md text-xs font-medium flex items-center space-x-1.5 shadow-xs transition-colors cursor-pointer"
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
                      <h2 className="text-sm font-bold text-slate-800 flex items-center space-x-1.5">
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
                          className="bg-white border border-slate-200 rounded-lg hover:border-brand-500/70 p-3.5 transition-all duration-150 cursor-pointer shadow-xs group flex items-start justify-between"
                        >
                          <div className="flex items-start space-x-3 min-w-0 flex-1 pr-2">
                            <div className="w-10 h-10 rounded-lg bg-brand-50 border border-brand-200/60 flex items-center justify-center text-brand-700 font-bold text-sm shrink-0 mt-0.5">
                              {p.code}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center space-x-2 flex-wrap">
                                <span className="text-sm font-bold text-slate-900 group-hover:text-brand-700 transition-colors">
                                  {p.name}
                                </span>
                                <span className="text-xs px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200 font-mono">
                                  {p.version}
                                </span>
                              </div>
                              <p className="text-xs text-slate-500 line-clamp-1 mt-1">
                                {p.description}
                              </p>
                              <div className="flex items-center space-x-2 text-[11px] text-slate-400 mt-2 flex-wrap">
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
                              className="h-7 px-2.5 rounded bg-brand-50 hover:bg-brand-700 hover:text-white text-brand-700 text-xs font-medium transition-colors flex items-center space-x-1 cursor-pointer"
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
                    <h2 className="text-sm font-bold text-slate-800 flex items-center space-x-1.5">
                      <span>全部项目</span>
                      <span className="text-xs px-1.5 py-0.2 rounded-full bg-slate-100 text-slate-600 font-mono font-medium">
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
                        className="mt-3 text-xs text-brand-700 hover:text-brand-800 font-medium px-3 py-1.5 rounded border border-brand-200 bg-brand-50/50 hover:bg-brand-50 cursor-pointer"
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
                        按冻结决议与 ADR-009：Project Template
                        仅用于创建时一次性初始化，不形成永久 Project Type。
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setCreateModalOpen(true)}
                    className="h-8 px-3.5 rounded-md bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors cursor-pointer shrink-0 shadow-2xs"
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
