import React from "react";
import type { Organization, Project, OperatorUser } from "../../types.ts";
import { TopBar } from "../layout/TopBar.tsx";
import { ProjectSidebar } from "../layout/ProjectSidebar.tsx";
import { WorkspaceSlot } from "./WorkspaceSlot.tsx";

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
  return (
    <div className="h-full flex flex-col overflow-hidden bg-slate-50">
      {/* 1. Global Top Bar */}
      <TopBar
        user={user}
        currentOrg={currentOrg}
        currentProject={currentProject}
        activeScope="project"
        pageTitle={
          activeRoute === "overview"
            ? "总览"
            : activeRoute === "documents"
              ? "文档"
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
        />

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
