import React, { useState } from "react";
import {
  ConsoleIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type {
  OperatorUser,
  Organization,
  Project,
  ProjectNavItem,
} from "../../types.ts";
import { PROJECT_NAV_ITEMS } from "../../fixtures/mockData.ts";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { ProjectSwitcherPopover } from "./ProjectSwitcherPopover.tsx";

interface ProjectSidebarProps {
  currentProject: Project;
  projects: Project[];
  currentOrg: Organization;
  user: OperatorUser;
  activeRoute: string;
  /** 项目计数（文档/FAQ/成员/空间/站点）；缺失的键不渲染徽标。 */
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

  React.useEffect(() => {
    setSwitcherOpen(initialSwitcherOpen);
  }, [initialSwitcherOpen]);

  const overviewItem = PROJECT_NAV_ITEMS.find((i) => i.id === "overview")!;
  const spacesItem = PROJECT_NAV_ITEMS.find((i) => i.id === "spaces")!;
  const contentItems = PROJECT_NAV_ITEMS.filter((i) => i.section === "content");
  const releaseAndOpsItems = [
    ...PROJECT_NAV_ITEMS.filter(
      (i) => i.section === "knowledge" && i.id !== "spaces",
    ),
    ...PROJECT_NAV_ITEMS.filter((i) => i.section === "operations"),
  ];
  const mgmtItems = PROJECT_NAV_ITEMS.filter((i) => i.section === "management");

  const renderNavItem = (item: ProjectNavItem, isActiveOverride?: boolean) => {
    // 计数以真实或演示服务的读取结果为准，缺失时省略。
    const count = counts?.[item.id];
    const isActive = isActiveOverride ?? activeRoute === item.id;
    return (
      <button
        key={item.id}
        type="button"
        data-testid={`sidebar-nav-${item.id}`}
        onClick={() => onSelectRoute(item.id)}
        aria-current={isActive ? "page" : undefined}
        className={cn(
          "relative flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isActive
            ? "bg-accent text-accent-foreground before:absolute before:inset-y-2 before:inset-s-0 before:w-0.5 before:rounded-full before:bg-primary"
            : "text-secondary-foreground hover:bg-secondary hover:text-foreground",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <ConsoleIcon name={item.icon} size={16} />
          <span className="truncate">{item.label}</span>
        </span>
        {count !== undefined && (
          <StatusBadge
            tone={isActive ? "accent" : "neutral"}
            variant={isActive ? "default" : "outline"}
            className="px-1.5 py-0 font-mono text-[11px] tabular-nums"
          >
            {count}
          </StatusBadge>
        )}
      </button>
    );
  };

  const renderNavGroup = (title: string, items: ProjectNavItem[]) => (
    <div>
      <div className="px-3 pb-2 text-xs font-medium text-muted-foreground">
        {title}
      </div>
      <div className="space-y-1">
        {items.map((item) => renderNavItem(item))}
      </div>
    </div>
  );

  return (
    <aside
      className={cn(
        "relative z-30 flex h-full w-60 shrink-0 flex-col justify-between border-r border-border bg-muted select-none",
        className,
      )}
    >
      {/* Project Switcher Header (Single Switcher only inside Project) */}
      <div className="border-b border-border p-3">
        <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              title="切换项目 (组织内)"
              aria-expanded={switcherOpen}
              aria-haspopup="dialog"
              className={cn(
                "group flex w-full cursor-pointer items-center justify-between rounded-lg border border-border p-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                switcherOpen ? "bg-accent" : "bg-surface hover:bg-secondary",
              )}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-xs font-semibold text-foreground">
                  {currentProject.code}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-semibold text-foreground">
                      {currentProject.name}
                    </span>
                    {currentProject.version && (
                      <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                        {currentProject.version}
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {currentOrg.fullName}
                  </div>
                </div>
              </div>
              <div className="ml-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors group-hover:text-foreground">
                <ConsoleIcon
                  name={switcherOpen ? "expand_less" : "unfold_more"}
                  size={16}
                />
              </div>
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            sideOffset={8}
            aria-label="切换项目"
            className="w-72 max-w-[calc(100vw-24px)] overflow-hidden p-0"
          >
            <ProjectSwitcherPopover
              currentProject={currentProject}
              projects={projects}
              currentOrg={currentOrg}
              onSelectProject={onSelectProject}
              onNavigateToHub={onNavigateToHub}
              onOpenCreateProject={onOpenCreateProject}
              onClose={() => setSwitcherOpen(false)}
            />
          </PopoverContent>
        </Popover>
      </div>

      {/* Navigation Routes */}
      <nav
        aria-label="项目导航"
        className="flex-1 space-y-4 overflow-y-auto px-3 py-4"
      >
        {/* 1. 总览与知识空间（单菜单进入列表，点击列表项进入空间工作台） */}
        <div className="space-y-1">
          {renderNavItem(overviewItem)}
          {renderNavItem(spacesItem)}
        </div>

        {/* 2. 内容资产（全部文档降级至末尾） */}
        {renderNavGroup("内容资产", contentItems)}

        {/* 3. 发布与运营 */}
        {renderNavGroup("发布与运营", releaseAndOpsItems)}

        {/* 4. 项目管理 */}
        {renderNavGroup("项目管理", mgmtItems)}
      </nav>

      {/* Bottom Footer: Help */}
      <div className="border-t border-border p-3">
        <div className="flex min-h-9 items-center gap-2 rounded-lg px-3 text-[13px] font-medium text-muted-foreground">
          <ConsoleIcon name="help_center" size={18} />
          <span>帮助与文档</span>
        </div>
      </div>
    </aside>
  );
};
