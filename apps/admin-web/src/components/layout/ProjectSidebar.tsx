import React, { useState, useRef } from "react";
import type {
  Project,
  Organization,
  OperatorUser,
  ProjectNavItem,
} from "../../types.ts";
import { PROJECT_NAV_ITEMS } from "../../fixtures/mockData.ts";
import { ProjectSwitcherPopover } from "./ProjectSwitcherPopover.tsx";
import { Icon } from "../common/Icon.tsx";

interface ProjectSidebarProps {
  currentProject: Project;
  projects: Project[];
  currentOrg: Organization;
  user: OperatorUser;
  activeRoute: string;
  initialSwitcherOpen?: boolean;
  onSelectRoute: (routeId: string) => void;
  onSelectProject: (project: Project) => void;
  onNavigateToHub: () => void;
  onOpenCreateProject?: () => void;
  /** 附加显示类（响应式宿主用于隐藏常驻侧栏，如 "hidden lg:flex"）。 */
  className?: string;
}

export const ProjectSidebar: React.FC<ProjectSidebarProps> = ({
  currentProject,
  projects,
  currentOrg,
  user,
  activeRoute,
  initialSwitcherOpen = false,
  onSelectRoute,
  onSelectProject,
  onNavigateToHub,
  onOpenCreateProject,
  className = "",
}) => {
  const [switcherOpen, setSwitcherOpen] = useState(initialSwitcherOpen);
  const triggerRef = useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    setSwitcherOpen(initialSwitcherOpen);
  }, [initialSwitcherOpen]);

  // Group nav items by section
  const overviewItem = PROJECT_NAV_ITEMS.find((i) => i.section === "overview")!;
  const contentItems = PROJECT_NAV_ITEMS.filter((i) => i.section === "content");
  const knowledgeItems = PROJECT_NAV_ITEMS.filter(
    (i) => i.section === "knowledge",
  );
  const opsItems = PROJECT_NAV_ITEMS.filter((i) => i.section === "operations");
  const mgmtItems = PROJECT_NAV_ITEMS.filter((i) => i.section === "management");

  const renderNavGroup = (title: string, items: ProjectNavItem[]) => (
    <div>
      <div className="px-2.5 pb-1 text-[11px] font-semibold text-slate-400 tracking-wider">
        {title}
      </div>
      <div className="space-y-0.5">
        {items.map((item) => {
          const isActive = activeRoute === item.id;
          const count =
            item.id === "sites" &&
            !window.location.hash.includes("demo=fixture")
              ? undefined
              : item.count;
          return (
            <button
              key={item.id}
              onClick={() => onSelectRoute(item.id)}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors text-left cursor-pointer group ${
                isActive
                  ? "nav-active"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Icon
                  name={item.icon}
                  size={18}
                  className={`shrink-0 ${
                    isActive
                      ? "text-brand-700"
                      : "text-slate-400 group-hover:text-slate-600"
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </div>
              {count !== undefined && (
                <span
                  className={`text-[11px] font-mono px-1.5 py-0.2 rounded transition-colors shrink-0 ${
                    isActive
                      ? "bg-brand-100 text-brand-700 font-medium"
                      : "text-slate-400 bg-slate-100 group-hover:bg-slate-200/60"
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <aside
      className={`w-60 bg-white border-r border-slate-200 flex-col justify-between shrink-0 select-none z-30 relative h-full ${className}`}
    >
      {/* Project Switcher Header (Single Switcher, No Org Switcher inside Project) */}
      <div className="p-2.5 border-b border-slate-200/80 bg-slate-50/50">
        <div className="relative">
          <div
            ref={triggerRef}
            tabIndex={0}
            onClick={() => setSwitcherOpen(!switcherOpen)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setSwitcherOpen(!switcherOpen);
              }
            }}
            className={`group flex items-center justify-between p-2 rounded-md border shadow-xs transition-all cursor-pointer outline-none focus:ring-2 focus:ring-brand-500 ${
              switcherOpen
                ? "bg-brand-50/80 border-brand-200"
                : "bg-white border-slate-200/90 hover:border-slate-300 hover:bg-slate-50/50"
            }`}
            title="切换项目 (组织内)"
            role="button"
            aria-expanded={switcherOpen}
            aria-haspopup="dialog"
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-7 h-7 rounded bg-brand-50 border border-brand-200/80 flex items-center justify-center text-brand-700 shrink-0 font-bold text-xs">
                {currentProject.code}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-slate-900 truncate tracking-tight">
                    {currentProject.name}
                  </span>
                  <span className="text-[10px] font-mono text-slate-500 bg-slate-100 px-1 py-0.2 rounded border border-slate-200 leading-none shrink-0">
                    {currentProject.version}
                  </span>
                </div>
                <div className="text-[10px] text-slate-400 truncate leading-none mt-1">
                  {currentOrg.fullName}
                </div>
              </div>
            </div>
            <div className="w-5 h-5 rounded flex items-center justify-center text-slate-400 group-hover:text-slate-600 transition-colors shrink-0 ml-1">
              <Icon
                name={switcherOpen ? "expand_less" : "unfold_more"}
                size={16}
              />
            </div>
          </div>

          {/* Project Switcher Dropdown Popover */}
          {switcherOpen && (
            <ProjectSwitcherPopover
              currentProject={currentProject}
              projects={projects}
              currentOrg={currentOrg}
              triggerRef={triggerRef}
              onSelectProject={onSelectProject}
              onNavigateToHub={onNavigateToHub}
              onOpenCreateProject={onOpenCreateProject}
              onClose={() => setSwitcherOpen(false)}
            />
          )}
        </div>
      </div>

      {/* Navigation Routes (Exactly 13 Project-scoped Routes) */}
      <nav
        aria-label="项目导航"
        className="flex-1 overflow-y-auto px-2 py-3 space-y-4 text-xs font-medium"
      >
        {/* 1. 总览 */}
        <div>
          <button
            onClick={() => onSelectRoute("overview")}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors text-left cursor-pointer group ${
              activeRoute === "overview"
                ? "nav-active"
                : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
            }`}
          >
            <div className="flex items-center gap-2">
              <Icon
                name={overviewItem.icon}
                size={18}
                className={
                  activeRoute === "overview"
                    ? "text-brand-700"
                    : "text-slate-400"
                }
              />
              <span>{overviewItem.label}</span>
            </div>
          </button>
        </div>

        {/* 2. 内容 */}
        {renderNavGroup("内容", contentItems)}

        {/* 3. 知识与发布 */}
        {renderNavGroup("知识与发布", knowledgeItems)}

        {/* 4. 运营 */}
        {renderNavGroup("运营", opsItems)}

        {/* 5. 管理 */}
        {renderNavGroup("管理", mgmtItems)}
      </nav>

      {/* Bottom Footer: Help & Operator Info */}
      <div className="p-2 border-t border-slate-100 space-y-1">
        <a
          href="javascript:void(0)"
          className="flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors"
        >
          <Icon name="help_center" size={18} className="text-slate-400" />
          <span>帮助与文档</span>
        </a>

        {/* Operator User Block */}
        <div className="flex items-center gap-2.5 px-2.5 py-2 rounded-md hover:bg-slate-50 transition-colors cursor-pointer">
          <div className="w-7 h-7 rounded-full bg-brand-50 border border-brand-200 text-brand-700 font-semibold text-xs flex items-center justify-center shrink-0">
            {user.name.slice(0, 1)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-slate-800 truncate leading-none">
              {user.name} ({user.englishName})
            </div>
            <div className="text-[10px] text-slate-400 truncate mt-1 leading-none">
              {user.title}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
};
