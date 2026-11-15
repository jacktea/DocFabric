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

  // 冻结决定 9：最多展示 3 个站点，多出展示 +N
  const visibleSites = project.sites.slice(0, 3);
  const extraSitesCount = project.sites.length - visibleSites.length;
  const metricsAvailable = project.metricsAvailable !== false;

  if (viewMode === "list") {
    return (
      <div className="console-panel p-4 transition-colors flex items-center justify-between gap-2 group">
        <div className="flex items-center space-x-3.5 min-w-0 flex-1 pr-4">
          <div className="w-10 h-10 rounded-lg bg-[var(--console-hover)] text-[var(--console-ink)] flex items-center justify-center shrink-0 font-semibold text-sm">
            {project.code}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center space-x-2 flex-wrap">
              <h3 className="text-sm font-semibold text-slate-800 group-hover:text-brand-700 transition-colors truncate">
                {project.name}
              </h3>
              <span className="console-count">{project.version}</span>
              {project.status === "archived" && (
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 border border-amber-200 font-medium">
                  已归档
                </span>
              )}
              <span className="text-xs text-slate-400">·</span>
              <span className="text-xs text-slate-500 truncate">
                {project.team}
              </span>
            </div>
            <p className="text-xs text-slate-500 truncate mt-1">
              {project.description}
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-4 shrink-0">
          <div className="text-right hidden md:block">
            {metricsAvailable ? (
              <>
                <div className="text-xs font-mono font-medium text-slate-700">
                  {project.contentCount} 项内容 · {project.sitesCount} 个站点
                </div>
                <div className="console-muted text-xs">
                  {project.lastVisited}
                </div>
              </>
            ) : (
              <div className="console-muted text-xs">内容/站点统计未提供</div>
            )}
          </div>

          <button
            onClick={() => onEnterProject(project)}
            className="console-button"
          >
            <span>进入项目</span>
            <Icon name="arrow_forward" size={16} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="console-panel flex flex-col justify-between group overflow-hidden">
      <div className="p-4 border-b border-slate-100">
        <div className="flex items-start justify-between">
          <div className="flex items-start space-x-3 min-w-0 flex-1">
            <div className="w-10 h-10 rounded-lg bg-[var(--console-hover)] text-[var(--console-ink)] flex items-center justify-center shrink-0 font-semibold text-sm">
              {project.code}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center space-x-2 flex-wrap">
                <h3 className="text-base font-semibold text-slate-900 group-hover:text-brand-700 transition-colors truncate">
                  {project.name}
                </h3>
                <span className="console-count">{project.version}</span>
                {project.status === "archived" && (
                  <span className="px-1.5 py-0.2 rounded text-[11px] bg-amber-50 text-amber-700 border border-amber-200 font-medium shrink-0">
                    已归档
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed line-clamp-2">
                {project.description}
              </p>
            </div>
          </div>

          <button
            className="text-slate-400 hover:text-slate-700 p-1 rounded hover:bg-slate-100 transition-colors shrink-0 ml-2"
            title="更多操作"
          >
            <Icon name="more_vert" size={18} />
          </button>
        </div>

        {/* Project Metrics Summary (项知识内容 / 发布站点 / 待复核隐患) */}
        {metricsAvailable ? (
          <div className="grid grid-cols-3 gap-2 mt-4 bg-[var(--console-sidebar)] rounded-lg p-3 text-xs">
            <div className="px-2">
              <div className="text-[11px] text-slate-500 font-medium">
                知识内容
              </div>
              <div className="text-sm font-medium text-slate-800 mt-1 tabular-nums">
                {project.contentCount}{" "}
                <span className="console-muted text-xs font-normal">项</span>
              </div>
            </div>
            <div className="px-2 border-l border-slate-200">
              <div className="text-[11px] text-slate-500 font-medium">
                发布站点
              </div>
              <div className="text-sm font-medium text-slate-800 mt-1 tabular-nums">
                {project.sitesCount}{" "}
                <span className="console-muted text-xs font-normal">个</span>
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
        ) : (
          <div className="mt-4 pt-3 border-t border-slate-100 console-muted text-xs leading-relaxed">
            内容、站点和成员统计暂不可用
          </div>
        )}

        {/* Sites Badges (最多展示 3 个，超过展示 +N) */}
        <div className="flex flex-wrap items-center gap-1.5 mt-3">
          <span className="console-muted text-xs mr-1">发布站点:</span>
          {metricsAvailable ? (
            <>
              {visibleSites.map((site) => (
                <span
                  key={site.id}
                  className="console-muted inline-flex items-center gap-1 rounded-md bg-[var(--console-sidebar)] px-2 py-1 text-xs"
                >
                  <Icon name={getSiteIcon(site.type)} size={16} />
                  <span>{site.name}</span>
                </span>
              ))}
              {extraSitesCount > 0 && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-mono text-slate-500 bg-slate-100 border border-slate-200">
                  +{extraSitesCount}
                </span>
              )}
              {project.sites.length === 0 && (
                <span className="console-muted text-xs">暂无站点</span>
              )}
            </>
          ) : (
            <span className="console-muted text-xs">站点数据暂不可用</span>
          )}
        </div>
      </div>

      {/* Card Footer */}
      <div className="px-4 py-3 bg-[var(--console-sidebar)] flex items-center justify-between text-xs">
        <div className="flex items-center space-x-2 text-slate-500 truncate min-w-0 mr-2">
          <span className="truncate">{project.team}</span>
          {metricsAvailable ? (
            <>
              <span>·</span>
              <span className="shrink-0">成员 {project.membersCount} 位</span>
              <span>·</span>
              <span className="font-mono shrink-0">{project.lastUpdated}</span>
            </>
          ) : (
            <span className="console-muted text-xs">
              · 成员与更新时间未提供
            </span>
          )}
        </div>

        <button
          onClick={() => onEnterProject(project)}
          className="console-button"
        >
          <span>进入项目</span>
          <Icon name="arrow_forward" size={16} />
        </button>
      </div>
    </div>
  );
};
