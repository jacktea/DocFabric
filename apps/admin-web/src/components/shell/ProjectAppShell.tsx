import React, { useEffect, useState } from "react";
import type { Organization, Project, OperatorUser } from "../../types.ts";
import {
  DefaultDocumentService,
  HttpDocumentService,
  type DocumentService,
} from "../../services/documentService.ts";
import {
  FixtureFaqService,
  HttpFaqService,
  type FaqService,
} from "../../services/faqService.ts";
import {
  FixtureTeamService,
  HttpTeamService,
  type TeamService,
} from "../../services/teamService.ts";
import { HttpSiteService } from "../../services/siteService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http.ts";
import { TopBar } from "../layout/TopBar.tsx";
import { ProjectSidebar } from "../layout/ProjectSidebar.tsx";
import { WorkspaceSlot } from "./WorkspaceSlot.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
import { ProjectQuickSearch } from "../search/ProjectQuickSearch.tsx";

interface ProjectAppShellProps {
  demo: boolean;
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

async function countAllFaqs(
  service: FaqService,
  projectId: string,
): Promise<number> {
  let cursor: string | null = null;
  let total = 0;
  do {
    const page = await service.listFaqs(projectId, {
      limit: 100,
      cursor: cursor ?? undefined,
    });
    total += page.items.length;
    cursor = page.nextCursor;
  } while (cursor);
  return total;
}

async function countAllMembers(
  service: TeamService,
  projectId: string,
): Promise<number> {
  let cursor: string | null = null;
  let total = 0;
  do {
    const page = await service.listProjectMembers(projectId, {
      limit: 100,
      cursor: cursor ?? undefined,
    });
    total += page.items.length;
    cursor = page.nextCursor;
  } while (cursor);
  return total;
}

export const ProjectAppShell: React.FC<ProjectAppShellProps> = ({
  demo,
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
  // 侧栏计数只来自列表读取（文档/FAQ/成员/站点）：演示模式读 fixture 数据，
  // 真实模式读接口，失败或无权时省略徽标，不回退到 fixtures 的常量。
  const [navCounts, setNavCounts] = useState<Record<string, number>>({});
  const projectId = currentProject.id;
  const sitesLength = currentProject.sites?.length ?? 0;
  useEffect(() => {
    let alive = true;
    setNavCounts({});
    if (!projectId) return;
    const documents: DocumentService = demo
      ? new DefaultDocumentService()
      : new HttpDocumentService();
    const faqs: FaqService = demo
      ? new FixtureFaqService()
      : new HttpFaqService();
    const teams: TeamService = demo
      ? new FixtureTeamService()
      : new HttpTeamService();
    // 演示模式的站点挂在 project fixture 上；真实模式没有站点内联字段，
    // 只能读站点上下文，读不到就不显示徽标。
    const siteCount: Promise<number> = demo
      ? Promise.resolve(sitesLength)
      : new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS)
          .load(projectId)
          .then((context) => context.sites.length);
    void Promise.allSettled([
      documents.listDocuments(projectId).then((result) => result.summary.total),
      countAllFaqs(faqs, projectId),
      countAllMembers(teams, projectId),
      siteCount,
    ]).then(([documentCount, faqCount, memberCount, sites]) => {
      if (!alive) return;
      const next: Record<string, number> = {};
      if (documentCount.status === "fulfilled")
        next.documents = documentCount.value;
      if (faqCount.status === "fulfilled") next.faq = faqCount.value;
      if (memberCount.status === "fulfilled") next.members = memberCount.value;
      if (sites.status === "fulfilled") next.sites = sites.value;
      setNavCounts(next);
    });
    return () => {
      alive = false;
    };
  }, [demo, projectId, sitesLength]);
  // <1024 导航抽屉（状态矩阵"≤768单栏/导航抽屉"）；≥1024 侧边栏常驻。导航内容不变。
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const drawerClose = () => setNavDrawerOpen(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  useEffect(() => {
    if (activeRoute !== "search") setSearchFocusRequest(0);
  }, [activeRoute]);
  const openRoute = (routeId: string) => {
    if (routeId === "search") {
      setSearchFocusRequest((request) => request + 1);
      if (activeRoute !== "search") onSelectRoute(routeId);
    } else {
      onSelectRoute(routeId);
    }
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
        search={
          projectId && (
            <ProjectQuickSearch
              key={`${projectId}/${demo}`}
              project={currentProject}
              demo={demo}
            />
          )
        }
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
          counts={navCounts}
          currentProject={currentProject}
          projects={projects}
          currentOrg={currentOrg}
          user={user}
          activeRoute={activeRoute}
          initialSwitcherOpen={initialSwitcherOpen}
          onSelectRoute={openRoute}
          onSelectProject={onSelectProject}
          onNavigateToHub={onNavigateToHub}
          onOpenCreateProject={onOpenCreateProject}
          className="hidden lg:flex"
        />

        {navDrawerOpen && (
          <ProjectNavDrawer onClose={drawerClose}>
            <ProjectSidebar
              counts={navCounts}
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
          searchFocusRequest={searchFocusRequest}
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
