import React from "react";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

interface ProjectCardProps {
  project: Project;
  viewMode: "grid" | "list";
  onEnterProject: (project: Project) => void;
}

export const ProjectCard: React.FC<ProjectCardProps> = ({
  project,
  viewMode,
  onEnterProject,
}) => {
  const getSiteBadgeClass = (type: string) => {
    switch (type) {
      case "help_center":
        return "bg-amber-50 text-amber-800 border-amber-200";
      case "developer_portal":
      case "community":
        return "bg-sky-50 text-sky-800 border-sky-200";
      case "internal_kb":
        return "bg-emerald-50 text-emerald-800 border-emerald-200";
      default:
        return "bg-purple-50 text-purple-800 border-purple-200";
    }
  };

  const getSiteIcon = (type: string) => {
    switch (type) {
      case "help_center":
        return "help_center";
      case "developer_portal":
        return "terminal";
      case "internal_kb":
        return "lock";
      case "community":
        return "code";
      default:
        return "description";
    }
  };

  if (viewMode === "list") {
    return (
      <div className="bg-white border border-slate-200 rounded hover:border-brand-500/70 p-3 transition-all duration-150 flex items-center justify-between shadow-xs group">
        <div className="flex items-center space-x-3 min-w-0 flex-1 pr-4">
          <div className="w-9 h-9 rounded bg-brand-50 border border-brand-200/80 flex items-center justify-center text-brand-700 font-bold text-sm shrink-0">
            {project.code}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center space-x-2">
              <h3 className="text-sm font-semibold text-slate-800 group-hover:text-brand-700 transition-colors truncate">
                {project.name}
              </h3>
              <span className="text-[10px] font-mono px-1 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200">
                {project.version}
              </span>
              <span className="text-xs text-slate-400">·</span>
              <span className="text-xs text-slate-500 truncate">
                {project.team}
              </span>
            </div>
            <p className="text-xs text-slate-500 truncate mt-0.5">
              {project.description}
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-4 shrink-0">
          <div className="text-right hidden md:block">
            <div className="text-xs font-mono font-medium text-slate-700">
              {project.contentCount} 项内容 · {project.sitesCount} 个站点
            </div>
            <div className="text-[11px] text-slate-400">
              {project.lastVisited}
            </div>
          </div>

          <button
            onClick={() => onEnterProject(project)}
            className="h-7 px-3 bg-brand-700 hover:bg-brand-800 text-white rounded text-xs font-medium transition-colors flex items-center space-x-1 cursor-pointer shadow-xs"
          >
            <span>进入项目</span>
            <Icon name="arrow_forward" size={13} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded hover:border-brand-500/70 transition-all duration-200 shadow-xs flex flex-col justify-between group">
      <div className="p-4 border-b border-slate-100">
        <div className="flex items-start justify-between">
          <div className="flex items-start space-x-3">
            <div className="w-11 h-11 rounded bg-brand-700 text-white flex items-center justify-center shrink-0 shadow-xs font-semibold text-lg">
              {project.code}
            </div>
            <div>
              <div className="flex items-center space-x-2 flex-wrap">
                <h3 className="text-base font-bold text-slate-900 group-hover:text-brand-700 transition-colors">
                  {project.name}
                </h3>
                <span className="px-1.5 py-0.2 rounded text-[11px] font-mono bg-brand-50 text-brand-700 border border-brand-200 font-medium">
                  {project.version}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed line-clamp-2">
                {project.description}
              </p>
            </div>
          </div>

          <button
            className="text-slate-400 hover:text-slate-700 p-1 rounded hover:bg-slate-100 transition-colors"
            title="更多操作"
          >
            <Icon name="more_vert" size={18} />
          </button>
        </div>

        {/* Project Metrics Summary */}
        <div className="grid grid-cols-3 gap-2 mt-4 pt-3 border-t border-slate-100 bg-slate-50/70 rounded p-2 text-xs">
          <div className="px-2">
            <div className="text-[11px] text-slate-500 font-medium">
              知识内容
            </div>
            <div className="text-sm font-semibold text-slate-800 mt-0.5 font-mono">
              {project.contentCount}{" "}
              <span className="text-xs font-normal text-slate-400">项</span>
            </div>
          </div>
          <div className="px-2 border-l border-slate-200">
            <div className="text-[11px] text-slate-500 font-medium">
              发布站点
            </div>
            <div className="text-sm font-semibold text-slate-800 mt-0.5 font-mono">
              {project.sitesCount}{" "}
              <span className="text-xs font-normal text-slate-400">个</span>
            </div>
          </div>
          <div className="px-2 border-l border-slate-200">
            <div className="text-[11px] text-slate-500 font-medium">
              待复核隐患
            </div>
            <div
              className={`text-sm font-semibold mt-0.5 font-mono ${
                project.risksCount > 0 ? "text-amber-700" : "text-emerald-700"
              }`}
            >
              {project.risksCount} 项
              {project.risksCount === 0 && (
                <span className="text-[10px] font-sans ml-1 text-emerald-600">
                  (良好)
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Sites Badges */}
        <div className="flex flex-wrap items-center gap-1.5 mt-3">
          <span className="text-[11px] text-slate-400 mr-1">发布站点:</span>
          {project.sites.map((site) => (
            <span
              key={site.id}
              className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[11px] border font-medium ${getSiteBadgeClass(
                site.type,
              )}`}
            >
              <Icon name={getSiteIcon(site.type)} size={13} />
              <span>{site.name}</span>
            </span>
          ))}
        </div>
      </div>

      {/* Card Footer */}
      <div className="px-4 py-2.5 bg-slate-50/50 flex items-center justify-between text-xs">
        <div className="flex items-center space-x-2 text-slate-500 truncate">
          <span className="truncate">{project.team}</span>
          <span>·</span>
          <span>成员 {project.membersCount} 位</span>
          <span>·</span>
          <span className="font-mono">{project.lastUpdated}</span>
        </div>

        <button
          onClick={() => onEnterProject(project)}
          className="h-7 px-3 bg-brand-700 text-white hover:bg-brand-800 rounded text-xs font-medium transition-colors flex items-center space-x-1 cursor-pointer shadow-xs shrink-0"
        >
          <span>进入项目</span>
          <Icon name="arrow_forward" size={13} />
        </button>
      </div>
    </div>
  );
};
