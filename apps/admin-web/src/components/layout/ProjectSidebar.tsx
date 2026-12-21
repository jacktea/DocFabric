import React, { useState } from "react";
import {
  Button,
  ConsoleIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type {
  OperatorUser,
  Organization,
  Project,
  ProjectNavItem,
} from "../../types.ts";
import { PROJECT_NAV_ITEMS } from "../../constants/navigation.ts";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { ProjectSwitcherPopover } from "./ProjectSwitcherPopover.tsx";

interface ProjectSidebarProps {
  currentProject: Project;
  projects: Project[];
  currentOrg: Organization;
  user: OperatorUser;
  organizationAdministrator?: boolean;
  activeRoute: string;
  /** 项目计数（文档/FAQ/成员/空间/站点）；缺失的键不渲染徽标。 */
  counts?: Readonly<Record<string, number | undefined>>;
  initialSwitcherOpen?: boolean;
  /** 桌面端 Icon Rail 收起态（56px）；移动端抽屉固定传 false。 */
  collapsed?: boolean;
  onToggleCollapse?: () => void;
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
  organizationAdministrator = false,
  activeRoute,
  counts,
  initialSwitcherOpen = false,
  collapsed = false,
  onToggleCollapse,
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
  const canViewAuditLogs =
    currentProject.role === "administrator" ||
    organizationAdministrator ||
    _user.role === "admin";
  const mgmtItems = PROJECT_NAV_ITEMS.filter(
    (item) =>
      item.section === "management" &&
      (canViewAuditLogs || item.id !== "audit-logs"),
  );

  const renderNavItem = (item: ProjectNavItem, isActiveOverride?: boolean) => {
    // 计数以真实或演示服务的读取结果为准，缺失时省略。
    const count = counts?.[item.id];
    const isActive = isActiveOverride ?? activeRoute === item.id;
    const button = (
      <button
        key={item.id}
        type="button"
        data-testid={`sidebar-nav-${item.id}`}
        onClick={() => onSelectRoute(item.id)}
        aria-current={isActive ? "page" : undefined}
        aria-label={collapsed ? item.label : undefined}
        className={cn(
          "relative flex min-h-9 w-full items-center rounded-lg text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
          collapsed
            ? "justify-center px-0"
            : "justify-between gap-2 px-3 text-left",
          isActive
            ? "bg-accent text-accent-foreground before:absolute before:inset-y-2 before:inset-s-0 before:w-0.5 before:rounded-full before:bg-primary"
            : "text-secondary-foreground hover:bg-secondary hover:text-foreground",
        )}
      >
        {collapsed ? (
          <ConsoleIcon name={item.icon} size={18} />
        ) : (
          <>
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
          </>
        )}
      </button>
    );

    if (!collapsed) return button;

    return (
      <Tooltip key={item.id}>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          {count !== undefined ? `${item.label} · ${count}` : item.label}
        </TooltipContent>
      </Tooltip>
    );
  };

  const renderNavGroup = (title: string, items: ProjectNavItem[]) => (
    <div>
      {collapsed ? (
        <Separator className="mx-auto my-2 w-6" />
      ) : (
        <div className="px-3 pb-2 text-xs font-medium text-muted-foreground">
          {title}
        </div>
      )}
      <div className="space-y-1">
        {items.map((item) => renderNavItem(item))}
      </div>
    </div>
  );

  const switcherTrigger = (
    <button
      type="button"
      title={collapsed ? undefined : "切换项目 (组织内)"}
      aria-label={
        collapsed
          ? `${currentProject.code} · ${currentProject.name} · 切换项目`
          : undefined
      }
      aria-expanded={switcherOpen}
      aria-haspopup="dialog"
      className={cn(
        "group flex cursor-pointer items-center rounded-lg border border-border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
        collapsed
          ? "size-10 justify-center p-0"
          : "w-full justify-between p-2 text-left",
        switcherOpen ? "bg-accent" : "bg-surface hover:bg-secondary",
      )}
    >
      {collapsed ? (
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-xs font-semibold text-foreground">
          {currentProject.code}
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-xs font-semibold text-foreground">
              {currentProject.code}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold text-foreground">
                {currentProject.name}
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
        </>
      )}
    </button>
  );

  const collapseToggleButton = onToggleCollapse ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-testid="sidebar-collapse-toggle"
          aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          aria-expanded={!collapsed}
          onClick={onToggleCollapse}
        >
          <ConsoleIcon
            name={collapsed ? "panel_left_open" : "panel_left_close"}
            size={16}
          />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {collapsed ? "展开侧栏 (⌘\\ / Ctrl+\\)" : "收起侧栏 (⌘\\ / Ctrl+\\)"}
      </TooltipContent>
    </Tooltip>
  ) : null;

  return (
    <aside
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "relative z-30 flex h-full shrink-0 flex-col justify-between border-r border-border bg-muted transition-[width] duration-150 select-none",
        collapsed ? "w-14" : "w-60",
        className,
      )}
    >
      {/* Project Switcher Header (Single Switcher only inside Project) */}
      <div
        className={cn(
          "border-b border-border",
          collapsed ? "flex justify-center p-2" : "p-3",
        )}
      >
        <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
          {collapsed ? (
            <Tooltip open={switcherOpen ? false : undefined}>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>{switcherTrigger}</PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8}>
                {currentProject.name} · 切换项目
              </TooltipContent>
            </Tooltip>
          ) : (
            <PopoverTrigger asChild>{switcherTrigger}</PopoverTrigger>
          )}
          <PopoverContent
            side={collapsed ? "right" : "bottom"}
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
        className={cn(
          "flex-1 overflow-y-auto py-4",
          collapsed ? "space-y-3 px-2" : "space-y-4 px-3",
        )}
      >
        {/* 1. 总览与知识空间（单菜单进入列表，点击列表项进入空间工作台） */}
        <div className="space-y-1">
          {renderNavItem(overviewItem)}
          {renderNavItem(spacesItem)}
        </div>

        {/* 2. 内容资产 */}
        {renderNavGroup("内容资产", contentItems)}

        {/* 3. 发布与运营 */}
        {renderNavGroup("发布与运营", releaseAndOpsItems)}

        {/* 4. 项目管理 */}
        {renderNavGroup("项目管理", mgmtItems)}
      </nav>

      {/* Bottom Footer: Help & Collapse Toggle */}
      <div
        className={cn(
          "border-t border-border",
          collapsed
            ? "flex flex-col items-center gap-1 p-2"
            : "flex items-center justify-between gap-2 p-3",
        )}
      >
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                role="img"
                aria-label="帮助与文档"
                className="flex size-8 items-center justify-center rounded-lg text-muted-foreground"
              >
                <ConsoleIcon name="help_center" size={18} />
              </div>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              帮助与文档
            </TooltipContent>
          </Tooltip>
        ) : (
          <div className="flex min-h-9 items-center gap-2 rounded-lg px-3 text-[13px] font-medium text-muted-foreground">
            <ConsoleIcon name="help_center" size={18} />
            <span>帮助与文档</span>
          </div>
        )}
        {collapseToggleButton}
      </div>
    </aside>
  );
};
