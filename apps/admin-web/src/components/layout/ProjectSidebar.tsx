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
  /** 项目计数（文档/FAQ/成员）；缺失的键不渲染徽标。 */
  counts?: Readonly<Record<string, number | undefined>>;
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
  user: _user,
  activeRoute,
  counts,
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

  const renderNavItem = (item: ProjectNavItem) => {
    // 计数以真实或演示服务的读取结果为准，缺失时省略。
    const count = counts?.[item.id];
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onSelectRoute(item.id)}
        aria-current={activeRoute === item.id ? "page" : undefined}
        className="console-nav-item"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Icon name={item.icon} size={16} />
          <span className="truncate">{item.label}</span>
        </span>
        {count !== undefined && <span className="console-count">{count}</span>}
      </button>
    );
  };

  const renderNavGroup = (title: string, items: ProjectNavItem[]) => (
    <div>
      <div className="console-nav-label">{title}</div>
      <div className="space-y-1">{items.map(renderNavItem)}</div>
    </div>
  );

  return (
    <aside
      className={`console-sidebar w-60 border-r flex-col justify-between shrink-0 select-none z-30 relative h-full ${className}`}
    >
      {/* Project Switcher Header (Single Switcher, No Org Switcher inside Project) */}
      <div className="p-3 border-b border-[var(--console-line)]">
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
            className={`group flex items-center justify-between p-2 rounded-lg border transition-colors cursor-pointer ${
              switcherOpen
                ? "bg-[var(--console-selected)] border-[var(--console-line)]"
                : "bg-[var(--console-surface)] border-[var(--console-line)] hover:bg-[var(--console-hover)]"
            }`}
            title="切换项目 (组织内)"
            role="button"
            aria-expanded={switcherOpen}
            aria-haspopup="dialog"
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <div className="w-8 h-8 rounded-lg bg-[var(--console-hover)] flex items-center justify-center text-[var(--console-ink)] shrink-0 font-semibold text-xs">
                {currentProject.code}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[13px] font-semibold text-[var(--console-ink)] truncate">
                    {currentProject.name}
                  </span>
                  <span className="console-count">
                    {currentProject.version}
                  </span>
                </div>
                <div className="console-muted text-xs truncate">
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
        className="flex-1 overflow-y-auto px-3 py-4 space-y-4"
      >
        {renderNavItem(overviewItem)}

        {/* 2. 内容 */}
        {renderNavGroup("内容", contentItems)}

        {/* 3. 知识与发布 */}
        {renderNavGroup("知识与发布", knowledgeItems)}

        {/* 4. 运营 */}
        {renderNavGroup("运营", opsItems)}

        {/* 5. 管理 */}
        {renderNavGroup("管理", mgmtItems)}
      </nav>

      {/* Bottom Footer: Help */}
      <div className="p-3 border-t border-[var(--console-line)]">
        <a
          href="javascript:void(0)"
          className="console-nav-item justify-start!"
        >
          <Icon name="help_center" size={18} className="text-slate-400" />
          <span>帮助与文档</span>
        </a>
      </div>
    </aside>
  );
};
