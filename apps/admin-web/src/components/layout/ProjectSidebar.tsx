import React, { useMemo, useState } from "react";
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
  SpaceItem,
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
  activeSpaceId?: string | null;
  spaces?: SpaceItem[];
  canCreateSpace?: boolean;
  /** 项目计数（文档/FAQ/成员/空间/站点）；缺失的键不渲染徽标。 */
  counts?: Readonly<Record<string, number | undefined>>;
  initialSwitcherOpen?: boolean;
  onSelectRoute: (routeId: string) => void;
  onSelectSpace?: (spaceId: string) => void;
  onOpenAllSpaces?: () => void;
  onOpenCreateSpace?: () => void;
  onSelectProject: (project: Project) => void;
  onNavigateToHub: () => void;
  onOpenCreateProject?: () => void;
  /** 附加显示类（响应式宿主用于隐藏常驻侧栏，如 "hidden lg:flex"）。 */
  className?: string;
}

const MAX_SIDEBAR_ACTIVE_SPACES = 6;

export const ProjectSidebar: React.FC<ProjectSidebarProps> = ({
  currentProject,
  projects,
  currentOrg,
  user: _user,
  activeRoute,
  activeSpaceId = null,
  spaces = [],
  canCreateSpace = false,
  counts,
  initialSwitcherOpen = false,
  onSelectRoute,
  onSelectSpace,
  onOpenAllSpaces,
  onOpenCreateSpace,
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

  const activeSpaces = useMemo(
    () => spaces.filter((s) => s.lifecycle === "active"),
    [spaces],
  );
  const visibleSpaces = useMemo(() => {
    const sliced = activeSpaces.slice(0, MAX_SIDEBAR_ACTIVE_SPACES);
    if (
      activeSpaceId &&
      !sliced.some((s) => s.id === activeSpaceId) &&
      activeSpaces.some((s) => s.id === activeSpaceId)
    ) {
      const activeSpace = activeSpaces.find((s) => s.id === activeSpaceId)!;
      return [activeSpace, ...sliced.slice(0, MAX_SIDEBAR_ACTIVE_SPACES - 1)];
    }
    return sliced;
  }, [activeSpaces, activeSpaceId]);
  const hasMoreSpaces = activeSpaces.length > MAX_SIDEBAR_ACTIVE_SPACES;

  const renderNavItem = (item: ProjectNavItem, isActiveOverride?: boolean) => {
    // 计数以真实或演示服务的读取结果为准，缺失时省略。
    const count = counts?.[item.id];
    const isActive = isActiveOverride ?? activeRoute === item.id;
    return (
      <button
        key={item.id}
        type="button"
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

  const spacesCount = counts?.[spacesItem.id];
  const isAllSpacesActive = activeRoute === "spaces" && !activeSpaceId;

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
        {renderNavItem(overviewItem)}

        {/* 1. 知识空间（一级核心入口：直达可见活跃空间 + 全部空间 / 新建空间） */}
        <div>
          <div className="flex items-center justify-between px-3 pb-2">
            <span className="text-xs font-medium text-muted-foreground">
              知识空间
            </span>
            {spacesCount !== undefined && (
              <StatusBadge
                tone="neutral"
                variant="outline"
                className="px-1.5 py-0 font-mono text-[11px] tabular-nums"
              >
                {spacesCount}
              </StatusBadge>
            )}
          </div>
          <div className="space-y-1">
            {visibleSpaces.map((space) => {
              const isSpaceActive =
                activeRoute === "spaces" && activeSpaceId === space.id;
              return (
                <button
                  key={space.id}
                  type="button"
                  data-testid={`sidebar-space-${space.id}`}
                  onClick={() =>
                    onSelectSpace
                      ? onSelectSpace(space.id)
                      : onSelectRoute("spaces")
                  }
                  aria-current={isSpaceActive ? "page" : undefined}
                  className={cn(
                    "relative flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isSpaceActive
                      ? "bg-accent text-accent-foreground before:absolute before:inset-y-2 before:inset-s-0 before:w-0.5 before:rounded-full before:bg-primary"
                      : "text-secondary-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ConsoleIcon name="folder_shared" size={16} />
                    <span className="truncate">{space.name}</span>
                  </span>
                </button>
              );
            })}
            {hasMoreSpaces && (
              <button
                type="button"
                data-testid="sidebar-view-all-spaces"
                onClick={() =>
                  onOpenAllSpaces ? onOpenAllSpaces() : onSelectRoute("spaces")
                }
                className="flex min-h-8 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium text-primary transition-colors hover:bg-secondary outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ConsoleIcon name="arrow_forward" size={14} />
                <span className="truncate">
                  查看全部 {activeSpaces.length} 个空间
                </span>
              </button>
            )}
            <div className="flex items-center gap-1 pt-0.5">
              <button
                type="button"
                data-testid="sidebar-all-spaces"
                onClick={() =>
                  onOpenAllSpaces ? onOpenAllSpaces() : onSelectRoute("spaces")
                }
                aria-current={isAllSpacesActive ? "page" : undefined}
                className={cn(
                  "relative flex min-h-8 flex-1 items-center gap-2 rounded-lg px-3 text-left text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isAllSpacesActive
                    ? "bg-accent text-accent-foreground before:absolute before:inset-y-1.5 before:inset-s-0 before:w-0.5 before:rounded-full before:bg-primary"
                    : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                )}
              >
                <ConsoleIcon name="layers" size={14} />
                <span className="truncate">全部空间</span>
              </button>
              {canCreateSpace && onOpenCreateSpace && (
                <button
                  type="button"
                  data-testid="sidebar-create-space"
                  title="新建空间"
                  aria-label="新建空间"
                  onClick={onOpenCreateSpace}
                  className="flex min-h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ConsoleIcon name="add" size={14} />
                  <span>新建空间</span>
                </button>
              )}
            </div>
          </div>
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
