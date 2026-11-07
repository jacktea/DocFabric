import React, { useState } from "react";
import type { Organization, Project, OperatorUser } from "../../types.ts";
import { TopBar } from "../layout/TopBar.tsx";
import { ProjectSidebar } from "../layout/ProjectSidebar.tsx";
import { WorkspaceSlot } from "./WorkspaceSlot.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";

interface ProjectAppShellProps {
  currentOrg: Organization;
  currentProject: Project;
  projects: Project[];
  user: OperatorUser;
  activeRoute: string;
  initialSwitcherOpen?: boolean;
  initialCreateOpen?: boolean;
  initialSpaceId?: string | null;
  initialSpaceTab?: "overview" | "structure" | "permissions" | "settings";
  onSelectRoute: (routeId: string) => void;
  onSelectProject: (project: Project) => void;
  onNavigateToHub: () => void;
  onOpenCreateProject?: () => void;
}

export const ProjectAppShell: React.FC<ProjectAppShellProps> = ({
  currentOrg,
  currentProject,
  projects,
  user,
  activeRoute,
  initialSwitcherOpen = false,
  initialCreateOpen = false,
  initialSpaceId = null,
  initialSpaceTab = "overview",
  onSelectRoute,
  onSelectProject,
  onNavigateToHub,
  onOpenCreateProject,
}) => {
  // <1024 导航抽屉（状态矩阵"≤768单栏/导航抽屉"）；≥1024 侧边栏常驻。导航内容不变。
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const drawerClose = () => setNavDrawerOpen(false);
  const openRoute = (routeId: string) => {
    onSelectRoute(routeId);
    drawerClose();
  };
  return (
    <div className="h-full flex flex-col overflow-hidden bg-slate-50">
      {/* 1. Global Top Bar */}
      <TopBar
        user={user}
        currentOrg={currentOrg}
        currentProject={currentProject}
        activeScope="project"
        onOpenNavDrawer={() => setNavDrawerOpen(true)}
        pageTitle={
          activeRoute === "overview"
            ? "总览"
            : activeRoute === "sites"
              ? "发布站点"
              : activeRoute === "documents"
                ? "文档"
                : activeRoute === "faq"
                  ? "FAQ"
                  : activeRoute === "api"
                    ? "API 定义"
                    : activeRoute === "spaces"
                      ? "知识空间"
                      : activeRoute === "assets"
                        ? "素材库"
                        : activeRoute === "snippets"
                          ? "复用内容"
                          : activeRoute === "versions"
                            ? "版本管理"
                            : activeRoute === "members"
                              ? "成员与权限"
                              : activeRoute === "search"
                                ? "搜索"
                                : activeRoute === "settings"
                                  ? "项目设置"
                                  : activeRoute
        }
        onNavigateToHub={onNavigateToHub}
      />

      {/* 2. Main Workspace: Project Sidebar + Content Slot */}
      <div className="flex-1 flex overflow-hidden">
        <ProjectSidebar
          currentProject={currentProject}
          projects={projects}
          currentOrg={currentOrg}
          user={user}
          activeRoute={activeRoute}
          initialSwitcherOpen={initialSwitcherOpen}
          onSelectRoute={onSelectRoute}
          onSelectProject={onSelectProject}
          onNavigateToHub={onNavigateToHub}
          onOpenCreateProject={onOpenCreateProject}
          className="hidden lg:flex"
        />

        {navDrawerOpen && (
          <ProjectNavDrawer onClose={drawerClose}>
            <ProjectSidebar
              currentProject={currentProject}
              projects={projects}
              currentOrg={currentOrg}
              user={user}
              activeRoute={activeRoute}
              onSelectRoute={openRoute}
              onSelectProject={(project) => {
                onSelectProject(project);
                drawerClose();
              }}
              onNavigateToHub={() => {
                onNavigateToHub();
                drawerClose();
              }}
              onOpenCreateProject={onOpenCreateProject}
              className="flex"
            />
          </ProjectNavDrawer>
        )}

        <WorkspaceSlot
          currentProject={currentProject}
          activeRoute={activeRoute}
          initialCreateOpen={initialCreateOpen}
          initialSpaceId={initialSpaceId}
          initialSpaceTab={initialSpaceTab}
        />
      </div>
    </div>
  );
};

/** <1024 的项目导航抽屉：遮罩 + 焦点移入/Tab 循环/Esc 关闭/关闭后焦点恢复。 */
function ProjectNavDrawer({
  onClose,
  children,
}: {
  onClose: () => void;
  children: React.ReactNode;
}) {
  const overlayRef = useDialogAccessibility({ onClose });
  return (
    <div
      className="lg:hidden fixed inset-0 z-50 bg-slate-900/40"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={overlayRef}
        role="dialog"
        aria-modal="true"
        aria-label="项目导航"
        className="absolute inset-y-0 left-0 w-60 max-w-[80vw] shadow-2xl"
      >
        <button
          type="button"
          aria-label="关闭导航"
          onClick={onClose}
          className="absolute top-2 right-2 z-10 p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 bg-white/80"
        >
          <IconClose />
        </button>
        {children}
      </div>
    </div>
  );
}

function IconClose() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M6 6l12 12M18 6L6 18"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
