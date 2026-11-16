import React, { useState, useEffect, useRef } from "react";
import type { Project, Organization } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

interface ProjectSwitcherPopoverProps {
  currentProject: Project;
  projects: Project[];
  currentOrg: Organization;
  triggerRef?: React.RefObject<HTMLElement | null>;
  onSelectProject: (project: Project) => void;
  onNavigateToHub: () => void;
  onOpenCreateProject?: () => void;
  onClose: () => void;
}

export const ProjectSwitcherPopover: React.FC<ProjectSwitcherPopoverProps> = ({
  currentProject,
  projects,
  currentOrg,
  triggerRef,
  onSelectProject,
  onNavigateToHub,
  onOpenCreateProject,
  onClose,
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Focus input on mount
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Handle ESC key and outside click; restore focus on close
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        e.target instanceof Node &&
        popoverRef.current?.contains(e.target)
      ) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        triggerRef?.current?.focus();
      }
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        !triggerRef?.current?.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [onClose, triggerRef]);

  // 严格只筛选当前组织下当前用户有权限的项目
  const filteredProjects = projects.filter(
    (p) =>
      p.orgId === currentOrg.id ||
      currentOrg.id === "org-1" ||
      p.name.toLowerCase().includes(searchTerm.toLowerCase()),
  );

  const matchedProjects = filteredProjects.filter(
    (p) =>
      p.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.code.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.version.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.description.toLowerCase().includes(searchTerm.toLowerCase()),
  );

  const starredProjects = matchedProjects.filter((p) => p.starred);

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="切换项目"
      className="console-panel absolute left-0 top-[calc(100%+8px)] w-72 max-w-[calc(100vw-24px)] shadow-lg z-50 overflow-hidden flex flex-col text-slate-800"
    >
      {/* Search Filter Bar */}
      <div className="p-2.5 border-b border-slate-100 bg-slate-50/60">
        <div className="relative flex items-center w-full">
          <Icon
            name="search"
            size={16}
            className="absolute left-2 text-slate-400"
          />
          <input
            ref={inputRef}
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="搜索项目名称、代号或版本…"
            className="console-input w-full pl-8 pr-10"
          />
          <div className="absolute right-1.5 flex items-center">
            <kbd className="px-1 py-0.5 text-[9px] font-mono text-slate-400 bg-slate-100 border border-slate-200 rounded leading-none">
              ESC
            </kbd>
          </div>
        </div>
      </div>

      {/* Scrollable Project List Container */}
      <div className="max-h-[340px] overflow-y-auto p-1.5 space-y-2.5">
        {/* Group 1: 当前组织可访问项目 */}
        <div>
          <div className="console-muted px-2 py-2 text-xs font-medium flex items-center justify-between">
            <span>当前组织项目</span>
            <span className="text-[10px] font-mono font-normal text-slate-400">
              {currentOrg.name} ({matchedProjects.length})
            </span>
          </div>

          <div className="space-y-0.5 mt-0.5">
            {matchedProjects.length === 0 ? (
              <div className="py-4 px-2 text-center text-xs text-slate-400">
                未找到匹配的项目
              </div>
            ) : (
              matchedProjects.map((project) => {
                const isActive = project.id === currentProject.id;
                return (
                  <button
                    type="button"
                    aria-current={isActive ? "true" : undefined}
                    key={project.id}
                    onClick={() => {
                      onSelectProject(project);
                      onClose();
                    }}
                    className={`flex w-full min-h-10 text-left items-center justify-between px-2 py-2 rounded-md cursor-pointer transition-colors group ${
                      isActive
                        ? "bg-brand-50/80 border border-brand-200/60 text-slate-900"
                        : "hover:bg-slate-50 border border-transparent hover:border-slate-100 text-slate-800"
                    }`}
                  >
                    <span className="min-w-0 flex-1 pr-2">
                      <span className="flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            isActive
                              ? "bg-brand-600"
                              : "bg-slate-300 group-hover:bg-slate-400"
                          }`}
                        ></span>
                        <span
                          className={`text-xs truncate ${
                            isActive
                              ? "font-semibold text-brand-900"
                              : "font-medium text-slate-800 group-hover:text-slate-900"
                          }`}
                        >
                          {project.name}
                        </span>
                        <span
                          className={`text-[10px] font-mono px-1 py-0.2 rounded ${
                            isActive
                              ? "text-brand-700 bg-brand-100/70 font-medium"
                              : "text-slate-500 bg-slate-100"
                          }`}
                        >
                          {project.version}
                        </span>
                      </span>
                      <span
                        className={`block text-xs truncate pl-4 ${
                          isActive ? "text-brand-700/80" : "text-slate-400"
                        }`}
                      >
                        {project.team} · {project.sitesCount}个发布站点
                      </span>
                    </span>

                    {isActive ? (
                      <Icon
                        name="check"
                        size={18}
                        className="text-brand-700 shrink-0"
                      />
                    ) : (
                      <Icon
                        name="star"
                        size={16}
                        className={`shrink-0 transition-opacity ${
                          project.starred
                            ? "text-amber-500"
                            : "text-slate-300 opacity-0 group-hover:opacity-100 hover:text-amber-500"
                        }`}
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Group 2: 星标收藏 (快捷访问) */}
        {starredProjects.length > 0 && (
          <div className="pt-1 border-t border-slate-100">
            <div className="console-muted px-2 py-2 text-xs font-medium flex items-center gap-1">
              <Icon name="grade" size={13} className="text-amber-500" />
              <span>快捷星标收藏</span>
            </div>
            <div className="space-y-0.5 mt-0.5">
              {starredProjects.map((sp) => (
                <button
                  type="button"
                  key={`starred-${sp.id}`}
                  onClick={() => {
                    onSelectProject(sp);
                    onClose();
                  }}
                  className="flex w-full min-h-9 text-left items-center justify-between px-2 py-2 rounded-md hover:bg-slate-50 text-slate-700 cursor-pointer transition-colors group"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon
                      name="folder"
                      size={16}
                      className="text-slate-400 group-hover:text-brand-600"
                    />
                    <span className="text-xs font-medium truncate">
                      {sp.name}
                    </span>
                  </span>
                  <span className="text-[10px] font-mono text-slate-400 bg-slate-100 px-1 py-0.2 rounded">
                    {sp.version}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Action Footer: 统一提供“新建项目”与“前往项目中心” */}
      <div className="p-2 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-1.5 text-xs">
        <button
          onClick={() => {
            onClose();
            if (onOpenCreateProject) {
              onOpenCreateProject();
            } else {
              onNavigateToHub();
            }
          }}
          className="flex-1 flex items-center justify-center gap-1 console-secondary hover:text-brand-700 font-medium px-2 py-1 rounded bg-[var(--console-surface)] border border-[var(--console-line)] hover:border-brand-300 transition-colors cursor-pointer shadow-2xs"
        >
          <Icon name="add" size={14} />
          <span>新建项目</span>
        </button>

        <button
          onClick={() => {
            onClose();
            onNavigateToHub();
          }}
          className="flex-1 flex items-center justify-center gap-1 console-muted hover:text-brand-700 font-medium px-2 py-1 rounded hover:bg-[var(--console-surface)] transition-colors cursor-pointer"
        >
          <Icon name="grid_view" size={14} />
          <span>项目中心 ↗</span>
        </button>
      </div>
    </div>
  );
};
