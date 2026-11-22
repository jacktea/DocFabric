import React, { useEffect, useState } from "react";
import type {
  OperatorUser,
  Organization,
  Project,
  SpaceItem,
} from "../../types.ts";
import {
  buildSpaceWorkspaceHash,
  buildSpacesListHash,
  type ParsedProjectRoute,
  type SpaceWorkspaceTab,
} from "../../utils/projectRoutes.ts";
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
import {
  DefaultSpaceService,
  HttpSpaceService,
  type SpaceService,
} from "../../services/spaceService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http.ts";
import { TopBar } from "../layout/TopBar.tsx";
import { ProjectSidebar } from "../layout/ProjectSidebar.tsx";
import { WorkspaceSlot } from "./WorkspaceSlot.tsx";
import { NavigationDrawer } from "../layout/NavigationDrawer.tsx";
import { ProjectQuickSearch } from "../search/ProjectQuickSearch.tsx";

interface ProjectAppShellProps {
  demo: boolean;
  currentOrg: Organization;
  currentProject: Project;
  projects: Project[];
  user: OperatorUser;
  activeRoute: string;
  parsedRoute?: ParsedProjectRoute;
  initialSwitcherOpen?: boolean;
  initialCreateOpen?: boolean;
  initialSpaceId?: string | null;
  registerSpaceSettingsLeave?: (check: (() => boolean) | null) => void;
  initialSpaceTab?: SpaceWorkspaceTab;
  onSyncRouteFromHash?: () => void;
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
  parsedRoute,
  initialSwitcherOpen = false,
  initialCreateOpen = false,
  initialSpaceId = null,
  initialSpaceTab = "workspace",
  registerSpaceSettingsLeave,
  onSyncRouteFromHash,
  onSelectRoute,
  onSelectProject,
  onNavigateToHub,
  onOpenCreateProject,
}) => {
  // 侧栏计数只来自列表读取（文档/FAQ/成员/站点）：演示模式读 fixture 数据，
  // 真实模式读接口，失败或无权时省略徽标，不回退到 fixtures 的常量。
  const [navCounts, setNavCounts] = useState<Record<string, number>>({});
  const [spacesList, setSpacesList] = useState<SpaceItem[]>([]);
  // 空间列表创建成功后由 SpaceListView 广播；侧栏计数在 shell 层统一刷新，
  // 不依赖路由切换（创建空间停留在列表页，activeRoute 不变）。
  const [countsVersion, setCountsVersion] = useState(0);
  useEffect(() => {
    const refresh = () => setCountsVersion((value) => value + 1);
    window.addEventListener("docfabric:spaces-changed", refresh);
    return () =>
      window.removeEventListener("docfabric:spaces-changed", refresh);
  }, []);
  const projectId = currentProject.id;
  const sitesLength = currentProject.sites?.length ?? 0;
  useEffect(() => {
    let alive = true;
    setNavCounts({});
    setSpacesList([]);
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
    const spaces: SpaceService = demo
      ? new DefaultSpaceService()
      : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS);
    // 演示模式的站点挂在 project fixture 上；真实模式没有站点内联字段，
    // 只能读站点上下文，读不到就不显示徽标。
    const siteCount: Promise<number> = demo
      ? Promise.resolve(sitesLength)
      : new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS)
          .load(projectId)
          .then((context) => context.sites.length);
    const spacesPromise = spaces.listSpaces(projectId);
    void spacesPromise
      .then((result) => {
        if (alive) setSpacesList(result.spaces);
      })
      .catch(() => {
        if (alive) setSpacesList([]);
      });
    void Promise.allSettled([
      documents.listDocuments(projectId).then((result) => result.summary.total),
      countAllFaqs(faqs, projectId),
      countAllMembers(teams, projectId),
      spacesPromise.then((result) => result.summary.totalSpaces),
      siteCount,
    ]).then(([documentCount, faqCount, memberCount, spaceCount, sites]) => {
      if (!alive) return;
      const next: Record<string, number> = {};
      if (documentCount.status === "fulfilled")
        next.documents = documentCount.value;
      if (faqCount.status === "fulfilled") next.faq = faqCount.value;
      if (memberCount.status === "fulfilled") next.members = memberCount.value;
      if (spaceCount.status === "fulfilled") next.spaces = spaceCount.value;
      if (sites.status === "fulfilled") next.sites = sites.value;
      setNavCounts(next);
    });
    return () => {
      alive = false;
    };
  }, [demo, projectId, sitesLength, countsVersion]);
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
  const activeSpaceId = parsedRoute?.spaceId ?? initialSpaceId ?? null;
  const activeSpaceName =
    activeSpaceId && spacesList.find((s) => s.id === activeSpaceId)?.name;
  const canCreateSpace =
    currentProject.status === "active" &&
    (demo || currentProject.role === "administrator");

  const handleSelectSpace = (spaceId: string) => {
    window.location.hash = buildSpaceWorkspaceHash(currentProject.id, spaceId, {
      demo,
    });
    drawerClose();
  };

  const handleOpenAllSpaces = () => {
    window.location.hash = buildSpacesListHash(currentProject.id, { demo });
    drawerClose();
  };

  const handleOpenCreateSpace = () => {
    window.location.hash = buildSpacesListHash(currentProject.id, {
      demo,
      create: true,
    });
    drawerClose();
  };

  return (
    <div className="console-shell flex h-full flex-col overflow-hidden bg-background text-foreground">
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
                ? parsedRoute?.deepLinkDocumentId
                  ? "文档工作区"
                  : "全部文档"
                : activeRoute === "faq"
                  ? "FAQ"
                  : activeRoute === "api"
                    ? "API 定义"
                    : activeRoute === "spaces"
                      ? activeSpaceName || "知识空间"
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
                                : activeRoute === "analytics"
                                  ? "访问分析"
                                  : activeRoute === "settings"
                                    ? "项目设置"
                                    : activeRoute
        }
        onNavigateToHub={onNavigateToHub}
      />

      {/* 2. Main Workspace: Project Sidebar + Content Slot */}
      <div className="flex flex-1 overflow-hidden">
        <ProjectSidebar
          counts={navCounts}
          currentProject={currentProject}
          projects={projects}
          currentOrg={currentOrg}
          user={user}
          activeRoute={activeRoute}
          activeSpaceId={activeSpaceId}
          spaces={spacesList}
          canCreateSpace={canCreateSpace}
          initialSwitcherOpen={initialSwitcherOpen}
          onSelectRoute={openRoute}
          onSelectSpace={handleSelectSpace}
          onOpenAllSpaces={handleOpenAllSpaces}
          onOpenCreateSpace={handleOpenCreateSpace}
          onSelectProject={onSelectProject}
          onNavigateToHub={onNavigateToHub}
          onOpenCreateProject={onOpenCreateProject}
          className="hidden lg:flex"
        />

        <NavigationDrawer
          label="项目导航"
          open={navDrawerOpen}
          onClose={drawerClose}
        >
          <ProjectSidebar
            counts={navCounts}
            currentProject={currentProject}
            projects={projects}
            currentOrg={currentOrg}
            user={user}
            activeRoute={activeRoute}
            activeSpaceId={activeSpaceId}
            spaces={spacesList}
            canCreateSpace={canCreateSpace}
            onSelectRoute={openRoute}
            onSelectSpace={handleSelectSpace}
            onOpenAllSpaces={handleOpenAllSpaces}
            onOpenCreateSpace={handleOpenCreateSpace}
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
        </NavigationDrawer>

        <WorkspaceSlot
          currentProject={currentProject}
          organizationName={currentOrg.name}
          demo={demo}
          activeRoute={activeRoute}
          parsedRoute={parsedRoute}
          searchFocusRequest={searchFocusRequest}
          initialCreateOpen={initialCreateOpen}
          initialSpaceId={activeSpaceId}
          initialSpaceTab={parsedRoute?.spaceTab ?? initialSpaceTab}
          writableSpaces={spacesList}
          registerSpaceSettingsLeave={registerSpaceSettingsLeave}
          onSyncRouteFromHash={onSyncRouteFromHash}
        />
      </div>
    </div>
  );
};
