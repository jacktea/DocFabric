import React, { useState, useMemo } from "react";
import type { Organization, Project } from "../../types.ts";
import { ProjectCard } from "./ProjectCard.tsx";
import { ProjectFilterToolbar } from "./ProjectFilterToolbar.tsx";
import { Icon } from "../common/Icon.tsx";

interface ProjectHubProps {
  currentOrg: Organization;
  projects: Project[];
  initialSearchTerm?: string;
  onEnterProject: (project: Project) => void;
}

export const ProjectHub: React.FC<ProjectHubProps> = ({
  currentOrg,
  projects,
  initialSearchTerm = "",
  onEnterProject,
}) => {
  const [searchTerm, setSearchTerm] = useState(initialSearchTerm);

  React.useEffect(() => {
    setSearchTerm(initialSearchTerm);
  }, [initialSearchTerm]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [teamFilter, setTeamFilter] = useState("all");
  const [sortBy, setSortBy] = useState("updated");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");

  // Get unique teams
  const teams = useMemo(() => {
    return Array.from(new Set(projects.map((p) => p.team)));
  }, [projects]);

  // Aggregate stats
  const totalContents = useMemo(
    () => projects.reduce((acc, p) => acc + p.contentCount, 0),
    [projects],
  );
  const totalSites = useMemo(
    () => projects.reduce((acc, p) => acc + p.sitesCount, 0),
    [projects],
  );
  const totalMembers = useMemo(
    () => projects.reduce((acc, p) => acc + p.membersCount, 0),
    [projects],
  );

  // Filtered and sorted projects
  const filteredProjects = useMemo(() => {
    return projects
      .filter((p) => {
        if (statusFilter !== "all" && p.status !== statusFilter) return false;
        if (teamFilter !== "all" && p.team !== teamFilter) return false;
        if (searchTerm) {
          const term = searchTerm.toLowerCase();
          return (
            p.name.toLowerCase().includes(term) ||
            p.code.toLowerCase().includes(term) ||
            p.version.toLowerCase().includes(term) ||
            p.team.toLowerCase().includes(term) ||
            p.description.toLowerCase().includes(term)
          );
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "name") return a.name.localeCompare(b.name, "zh-CN");
        if (sortBy === "content") return b.contentCount - a.contentCount;
        if (sortBy === "sites") return b.sitesCount - a.sitesCount;
        return 0; // default updated order
      });
  }, [projects, searchTerm, statusFilter, teamFilter, sortBy]);

  // Recent visited projects (take first 2 active)
  const recentProjects = useMemo(() => {
    return projects.slice(0, 2);
  }, [projects]);

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-slate-50/50 overflow-y-auto">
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
              onClick={() =>
                alert(
                  "【骨架占位】新建项目流程将在 Phase 1 接入，统一由组织中心触发",
                )
              }
              className="h-8 px-3.5 bg-brand-700 hover:bg-brand-800 text-white rounded text-xs font-medium flex items-center space-x-1.5 shadow-xs transition-colors cursor-pointer"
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
                {totalContents}
              </strong>{" "}
              项知识内容
            </span>
          </div>
          <span className="text-slate-300">·</span>
          <div className="flex items-center space-x-1.5">
            <Icon name="public" size={16} className="text-slate-400" />
            <span>
              <strong className="font-semibold text-slate-800 font-mono">
                {totalSites}
              </strong>{" "}
              个发布站点
            </span>
          </div>
          <span className="text-slate-300">·</span>
          <div className="flex items-center space-x-1.5">
            <Icon name="groups" size={16} className="text-slate-400" />
            <span>
              <strong className="font-semibold text-slate-800 font-mono">
                {totalMembers}
              </strong>{" "}
              位成员
            </span>
          </div>
        </div>
      </div>

      {/* Main Body Container */}
      <div className="p-6 space-y-6 max-w-7xl">
        {/* Recent Projects Section */}
        <div>
          <div className="flex items-center justify-between mb-2.5">
            <h2 className="text-sm font-bold text-slate-800 flex items-center space-x-1.5">
              <Icon name="history" size={18} className="text-slate-400" />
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
                className="bg-white border border-slate-200 rounded hover:border-brand-500/70 p-3.5 transition-all duration-150 cursor-pointer shadow-xs group flex items-start justify-between"
              >
                <div className="flex items-start space-x-3 min-w-0 flex-1 pr-2">
                  <div className="w-10 h-10 rounded bg-brand-50 border border-brand-200/60 flex items-center justify-center text-brand-700 font-bold text-sm shrink-0 mt-0.5">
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
                      <span className="font-mono">{p.contentCount} 项内容</span>
                      <span>·</span>
                      <span className="font-mono">{p.sitesCount} 个站点</span>
                      <span>·</span>
                      <span className="text-slate-400">{p.lastVisited}</span>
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
            <div className="w-full rounded-lg border-2 border-dashed border-slate-200 bg-white p-8 flex flex-col items-center justify-center text-center">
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

        {/* Template & Enterprise Quick Access Callout */}
        <div className="border border-slate-200 rounded p-4 bg-slate-100/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="w-9 h-9 rounded bg-brand-50 border border-brand-200/80 flex items-center justify-center text-brand-700 shrink-0">
              <Icon name="auto_stories" size={20} />
            </div>
            <div>
              <div className="flex items-center space-x-2 flex-wrap">
                <span className="text-xs font-bold text-slate-800">
                  从模板开始
                </span>
                <span className="text-slate-300">·</span>
                <span className="text-xs text-slate-500">
                  产品知识 · 开发者知识 · 内部知识 · 综合知识 · 空白项目
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                快速初始化常见知识项目结构，建立标准内容分类与站点配置。
              </p>
            </div>
          </div>
          <button
            onClick={() => alert("【骨架占位】项目模板库将在 Phase 1 接入")}
            className="h-8 px-3 rounded bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors cursor-pointer shrink-0"
          >
            浏览项目模板
          </button>
        </div>
      </div>
    </main>
  );
};
