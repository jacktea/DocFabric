import React, {
  Suspense,
  lazy,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import type { Organization, Project } from "./types.ts";
import {
  FIXTURE_ORGS,
  FIXTURE_PROJECTS,
  ORG_NAV_ITEMS,
} from "./fixtures/mockData.ts";
import {
  defaultProjectService,
  HttpProjectService,
  type ProjectService,
} from "./services/projectService.ts";
import { TopBar } from "./components/layout/TopBar.tsx";
import { NavigationDrawer } from "./components/layout/NavigationDrawer.tsx";
import {
  OrgSidebar,
  type OrgNavCounts,
} from "./components/layout/OrgSidebar.tsx";
import {
  LayoutPreferenceProvider,
  useLayoutPreferences,
} from "./components/layout/layoutPreferences.tsx";
import { ProjectHub } from "./components/hub/ProjectHub.tsx";
import { TeamsHub } from "./components/teams/TeamsHub.tsx";
import { OrganizationMembersView } from "./components/organizations/OrganizationMembersView.tsx";
import { OrganizationSettings } from "./components/organizations/OrganizationSettings.tsx";
import { OrganizationSiteRuntimesView } from "./components/organizations/OrganizationSiteRuntimesView.tsx";
import { OrganizationNotificationsView } from "./components/notifications/OrganizationNotificationsView.tsx";
import { IdentityIntegration } from "./components/identity/IdentityIntegration.tsx";
import { ApiTokensView } from "./components/identity/ApiTokensView.tsx";
import { ProjectAppShell } from "./components/shell/ProjectAppShell.tsx";
import {
  buildAllDocumentsHash,
  buildSpacesListHash,
  parseProjectHash,
  type ParsedProjectRoute,
  type SpaceWorkspaceTab,
} from "./utils/projectRoutes.ts";
import { CreateProjectModal } from "./components/hub/CreateProjectModal.tsx";
import { LoginPage } from "./components/auth/LoginPage.tsx";
import { ForcePasswordChange } from "./components/auth/ForcePasswordChange.tsx";
import { AuthProvider, useAuth } from "./auth/AuthProvider.tsx";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  ConsoleIcon,
  ThemeProvider,
  Toaster,
  TooltipProvider,
  initializeConsoleTheme,
} from "@docfabric/ui";
import { AsyncState } from "./components/patterns/AsyncState.tsx";

initializeConsoleTheme();

const UiShowcasePage = lazy(() =>
  import("./components/dev/UiShowcasePage.tsx").then((mod) => ({
    default: mod.UiShowcasePage,
  })),
);
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "./services/http.ts";
import {
  FixtureOrganizationMemberService,
  HttpOrganizationMemberService,
  type OrganizationMemberService,
} from "./services/organizationMemberService.ts";
import {
  FixtureTeamService,
  HttpTeamService,
  type TeamService,
} from "./services/teamService.ts";
import {
  FixtureIdentityService,
  HttpIdentityService,
  type IdentityService,
} from "./services/identityService.ts";
import {
  viewErrorFrom,
  type ViewError,
} from "./components/common/listStates.ts";

const EMPTY_PROJECT: Project = {
  id: "",
  orgId: "",
  code: "",
  name: "加载中…",
  description: "",
  team: "",
  contentCount: 0,
  sitesCount: 0,
  sites: [],
  risksCount: 0,
  membersCount: 0,
  lastVisited: "",
  lastUpdated: "",
  status: "active",
  metricsAvailable: false,
};

function organizationNav(path: string, legacyNav: string | null) {
  const [scope, section] = path.split("/");
  if (scope && scope !== "org") return "projects";
  const segment = section ?? legacyNav;
  return ORG_NAV_ITEMS.find((item) => item.path === segment)?.id ?? "projects";
}

/**
 * Count every item of a cursor-paginated collection. The sidebar badge is a
 * best-effort read: the caller turns a failure into "no badge" instead of a
 * wrong number, and the page guard stops a misbehaving cursor from looping.
 */
async function pageTotal<T>(
  fetchPage: (
    cursor?: string,
  ) => Promise<{ items: T[]; nextCursor: string | null }>,
): Promise<number> {
  let total = 0;
  let cursor: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const result = await fetchPage(cursor);
    total += result.items.length;
    if (!result.nextCursor || result.nextCursor === cursor) return total;
    cursor = result.nextCursor;
  }
  return total;
}

/**
 * App shell entry. P7-T008 removes the manual Core connection: the console
 * authenticates with the browser session cookie, selects an Organization from
 * the authenticated membership list, and derives every Http service from the
 * same-origin /api/v1 root. `?demo=fixture` remains the explicit offline mode.
 */
export const App: React.FC = () => (
  <ThemeProvider>
    <TooltipProvider>
      <LayoutPreferenceProvider>
        <AuthProvider>
          <AuthGate />
        </AuthProvider>
        <Toaster />
      </LayoutPreferenceProvider>
    </TooltipProvider>
  </ThemeProvider>
);

const AuthGate: React.FC = () => {
  const auth = useAuth();
  if (auth.status === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel="正在加载登录状态…"
        />
      </div>
    );
  }
  if (auth.status === "anonymous") return <LoginPage />;
  if (auth.status === "must_change") return <ForcePasswordChange />;
  if (auth.status === "error") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
        <Card className="w-full max-w-md shadow-xs">
          <CardContent className="space-y-4 p-6">
            <Alert variant="destructive">
              <ConsoleIcon name="error" size={16} />
              <AlertTitle>无法确认登录状态</AlertTitle>
              <AlertDescription>{auth.error}</AlertDescription>
            </Alert>
            <Button type="button" onClick={() => void auth.refresh()}>
              重试
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }
  return (
    <AppRoot
      key={JSON.stringify([
        auth.session?.principalId,
        auth.session?.organizationId,
      ])}
    />
  );
};

const AppRoot: React.FC = () => {
  const auth = useAuth();
  const demo = auth.demo;
  const { effectiveSidebarCollapsed, setInSpaceWorkspace, toggleSidebar } =
    useLayoutPreferences();
  const service = useMemo<ProjectService>(
    () => (demo ? defaultProjectService : new HttpProjectService()),
    [demo],
  );
  const memberDirectory = useMemo<OrganizationMemberService>(
    () =>
      demo
        ? new FixtureOrganizationMemberService({ organizationId: "org-1" })
        : new HttpOrganizationMemberService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );
  const teamDirectory = useMemo<TeamService>(
    () =>
      demo
        ? new FixtureTeamService()
        : new HttpTeamService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );
  const identityDirectory = useMemo<IdentityService>(
    () =>
      demo
        ? new FixtureIdentityService()
        : new HttpIdentityService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );

  const [orgCounts, setOrgCounts] = useState<OrgNavCounts>({});

  const [projects, setProjects] = useState<Project[]>([]);
  const [shellProjects, setShellProjects] = useState<Project[]>(
    demo ? FIXTURE_PROJECTS : [],
  );
  const [demoCurrentOrg, setDemoCurrentOrg] = useState<Organization>(
    FIXTURE_ORGS[0],
  );
  const [currentProject, setCurrentProject] = useState<Project>(
    demo ? FIXTURE_PROJECTS[0] : EMPTY_PROJECT,
  );
  const [activeScope, setActiveScope] = useState<"org" | "project">("org");
  const [orgDrawerOpen, setOrgDrawerOpen] = useState(false);
  useEffect(() => {
    if (activeScope === "project") setOrgDrawerOpen(false);
    if (activeScope === "org") setInSpaceWorkspace(false);
  }, [activeScope, setInSpaceWorkspace]);
  const [activeProjectRoute, setActiveProjectRoute] =
    useState<string>("overview");
  const [activeOrgNav, setActiveOrgNav] = useState(() => {
    const [path, query] = window.location.hash.replace(/^#\/?/, "").split("?");
    return organizationNav(path, new URLSearchParams(query).get("orgNav"));
  });
  const [isUiShowcaseRoute, setIsUiShowcaseRoute] = useState(
    () =>
      window.location.hash.replace(/^#\/?/, "").split("?")[0] === "ui-showcase",
  );
  const [initialSwitcherOpen, setInitialSwitcherOpen] = useState(false);
  const [initialSearchTerm, setInitialSearchTerm] = useState("");
  const [initialCreateModalOpen, setInitialCreateModalOpen] = useState(false);
  const [initialSpaceId, setInitialSpaceId] = useState<string | null>(null);
  const [initialSpaceTab, setInitialSpaceTab] =
    useState<SpaceWorkspaceTab>("workspace");
  const [parsedRoute, setParsedRoute] = useState<ParsedProjectRoute>(() =>
    parseProjectHash(window.location.hash),
  );
  const [shellCreateModalOpen, setShellCreateModalOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [settledProjectOrg, setSettledProjectOrg] = useState<string | null>(
    null,
  );
  const [hubError, setHubError] = useState<ViewError | null>(null);
  const [enterError, setEnterError] = useState<ViewError | null>(null);

  const organizations = useMemo<Organization[]>(() => {
    if (demo) return FIXTURE_ORGS;
    return auth.organizationModels.map((org) =>
      org.id === auth.session?.organizationId
        ? { ...org, projectsCount: projects.length }
        : org,
    );
  }, [
    auth.organizationModels,
    auth.session?.organizationId,
    demo,
    projects.length,
  ]);

  const currentOrganizationName =
    auth.session?.organizationName ??
    organizations.find((org) => org.id === auth.session?.organizationId)?.name;
  const sessionOrg = auth.session
    ? {
        id: auth.session.organizationId,
        name: currentOrganizationName ?? auth.session.organizationId,
        fullName: currentOrganizationName ?? auth.session.organizationId,
        plan: "已登录",
        projectsCount: projects.length,
        membersCount: 0,
        isCurrent: true,
      }
    : null;

  const shellOrg = demo
    ? demoCurrentOrg
    : (sessionOrg ?? organizations[0] ?? FIXTURE_ORGS[0]);

  const hubLoadSeqRef = useRef(0);
  const enterProjectSeqRef = useRef(0);

  const loadProjectsForOrg = useCallback(
    async (orgId: string) => {
      if (!orgId) return;
      const seq = ++hubLoadSeqRef.current;
      setLoading(true);
      setHubError(null);
      try {
        const res = await service.listProjects(orgId);
        if (seq !== hubLoadSeqRef.current) return;
        setProjects(res.projects);
        if (!service.demo) setShellProjects(res.projects);
      } catch (err) {
        if (seq !== hubLoadSeqRef.current) return;
        setHubError(viewErrorFrom(err));
      } finally {
        if (seq === hubLoadSeqRef.current) {
          setLoading(false);
          setSettledProjectOrg(orgId);
        }
      }
    },
    [service],
  );

  // Restore an intended route after OIDC; password login stays in place.
  useEffect(() => {
    if (auth.status !== "authenticated") return;
    let returnTo: string | null = null;
    try {
      returnTo = window.sessionStorage.getItem("docfabric:returnTo");
      if (returnTo) window.sessionStorage.removeItem("docfabric:returnTo");
    } catch {
      returnTo = null;
    }
    if (returnTo && returnTo !== "#/login") {
      window.location.hash = returnTo.replace(/^#/, "");
      return;
    }
    if (!window.location.hash || window.location.hash === "#/login") {
      window.location.hash = "#/org";
    }
  }, [auth.status]);

  const spaceSettingsLeave = useRef<(() => boolean) | null>(null);
  const organizationSettingsLeave = useRef<(() => boolean) | null>(null);
  const allowedOrganizationHref = useRef("");
  const organizationHistoryEntry = useRef(0);
  const registerOrganizationSettingsLeave = useCallback(
    (check: (() => boolean) | null) => {
      organizationSettingsLeave.current = check;
    },
    [],
  );
  const registerSpaceSettingsLeave = useCallback(
    (check: (() => boolean) | null) => {
      spaceSettingsLeave.current = check;
    },
    [],
  );
  const applyParsedHash = useCallback(
    (rawHashValue: string) => {
      const cleanHash = rawHashValue.replace(/^#\/?/, "");
      const [path = "", queryString = ""] = cleanHash.split("?");
      const searchParams = new URLSearchParams(queryString);
      setIsUiShowcaseRoute(path === "ui-showcase");

      setInitialSwitcherOpen(searchParams.get("switcher") === "open");
      setInitialCreateModalOpen(searchParams.get("create") === "open");
      setInitialSearchTerm(searchParams.get("search") || "");

      const parsed = parseProjectHash(rawHashValue);
      setParsedRoute(parsed);
      setInitialSpaceId(parsed.spaceId);
      setInitialSpaceTab(parsed.spaceTab);

      if (parsed.scope === "org") {
        setActiveScope("org");
        setActiveOrgNav(organizationNav(path, searchParams.get("orgNav")));
      } else {
        setActiveScope("project");
        if (parsed.projectKey) {
          const match = shellProjects.find(
            (project) =>
              project.id === parsed.projectKey ||
              project.name.toLowerCase() === parsed.projectKey!.toLowerCase(),
          );
          if (match) setCurrentProject(match);
          else if (!demo) setCurrentProject(EMPTY_PROJECT);
        }
        setActiveProjectRoute(parsed.route);
      }
    },
    [shellProjects, demo],
  );

  // Synchronize with URL hash for reproducible testing & navigation.
  useEffect(() => {
    const parseHash = (event?: HashChangeEvent) => {
      const entry = window.history.state?.docfabricHashEntry as
        number | undefined;
      const approved = allowedOrganizationHref.current === window.location.hash;
      if (event) allowedOrganizationHref.current = "";
      if (
        event &&
        !approved &&
        !window.location.hash.startsWith("#/login") &&
        organizationSettingsLeave.current?.() === false
      ) {
        // A rejected back/forward returns to the original history entry.
        allowedOrganizationHref.current = new URL(event.oldURL).hash;
        const delta =
          organizationHistoryEntry.current -
          (entry ?? organizationHistoryEntry.current + 1);
        if (delta) window.history.go(delta);
        else
          window.history.replaceState(window.history.state, "", event.oldURL);
        return;
      }
      if (
        event &&
        !window.location.hash.startsWith("#/login") &&
        spaceSettingsLeave.current?.() === false
      ) {
        window.history.replaceState(window.history.state, "", event.oldURL);
        return;
      }
      organizationHistoryEntry.current =
        entry ?? organizationHistoryEntry.current + 1;
      if (entry === undefined) {
        window.history.replaceState(
          {
            ...window.history.state,
            docfabricHashEntry: organizationHistoryEntry.current,
          },
          "",
        );
      }
      applyParsedHash(window.location.hash);
      if (event && parseProjectHash(window.location.hash).scope === "org") {
        setOrgDrawerOpen(false);
      }
    };

    parseHash();
    window.addEventListener("hashchange", parseHash);
    return () => window.removeEventListener("hashchange", parseHash);
  }, [applyParsedHash]);

  // Load the current session Organization's projects. Demo uses its fixture
  // service and keeps the fixture Organization list.
  useEffect(() => {
    if (demo) {
      void loadProjectsForOrg("org-1");
      return;
    }
    if (auth.session?.organizationId) {
      void loadProjectsForOrg(auth.session.organizationId);
    }
  }, [auth.session?.organizationId, demo, loadProjectsForOrg]);

  // Organization sidebar counters come from real reads, never fixtures: the
  // fixture services answer for org-1 in demo mode, and a failed read drops the
  // badge instead of showing a stale count. The Organization-scoped list
  // endpoints are readable by every member; a denied read just omits its badge.
  const directoryOrgId = demo ? "org-1" : shellOrg.id;
  useEffect(() => {
    if (activeScope !== "org" || !directoryOrgId) return;
    let cancelled = false;
    void (async () => {
      const [teams, members, provider] = await Promise.allSettled([
        pageTotal((cursor) =>
          teamDirectory.listTeams(directoryOrgId, { cursor, limit: 100 }),
        ),
        pageTotal((cursor) =>
          memberDirectory.listMembers(directoryOrgId, cursor, 100),
        ),
        identityDirectory.getProvider(directoryOrgId),
      ]);
      if (cancelled) return;
      setOrgCounts({
        teams: teams.status === "fulfilled" ? teams.value : undefined,
        members: members.status === "fulfilled" ? members.value : undefined,
        oidc:
          provider.status === "fulfilled" ? provider.value !== null : undefined,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [
    activeScope,
    directoryOrgId,
    teamDirectory,
    memberDirectory,
    identityDirectory,
  ]);

  const handleEnterProject = async (project: Project) => {
    const seq = ++enterProjectSeqRef.current;
    setEnterError(null);
    try {
      const confirmed = await service.getProject(project.id);
      if (seq !== enterProjectSeqRef.current) return;
      setCurrentProject(confirmed);
      setActiveScope("project");
      setActiveProjectRoute("overview");
      window.location.hash = `/projects/${encodeURIComponent(confirmed.id)}/overview${demo ? "?demo=fixture" : ""}`;
    } catch (err) {
      if (seq !== enterProjectSeqRef.current) return;
      setEnterError(viewErrorFrom(err));
    }
  };

  const organizationHref = (nav: string) =>
    `#/org${nav === "projects" ? "" : `/${nav}`}${demo ? "?demo=fixture" : ""}`;

  const navigateOrganization = (nav: string) => {
    enterProjectSeqRef.current += 1;
    const href = organizationHref(nav);
    if (href === window.location.hash) {
      setOrgDrawerOpen(false);
      return;
    }
    if (organizationSettingsLeave.current?.() === false) return;
    // The settings guard already accepted this in-app transition.
    allowedOrganizationHref.current = href;
    window.location.hash = href;
  };

  const handleNavigateToHub = () => navigateOrganization("projects");

  const handleSelectProject = (project: Project) => {
    window.location.hash = `/projects/${encodeURIComponent(project.id)}/${activeProjectRoute}${demo ? "?demo=fixture" : ""}`;
  };

  const handleSelectProjectRoute = (routeId: string) => {
    if (routeId === "documents") {
      window.location.hash = buildAllDocumentsHash(currentProject.id, demo);
      return;
    }
    if (routeId === "spaces") {
      window.location.hash = buildSpacesListHash(currentProject.id, { demo });
      return;
    }
    window.location.hash = `/projects/${encodeURIComponent(currentProject.id)}/${routeId}${demo ? "?demo=fixture" : ""}`;
  };

  const handleSelectOrg = async (org: Organization) => {
    if (activeOrgNav !== "projects" || org.id === shellOrg.id) return;
    if (demo) {
      setDemoCurrentOrg(org);
      await loadProjectsForOrg(org.id);
      return;
    }
    try {
      await auth.switchOrganization(org.id);
    } catch (err) {
      setHubError(viewErrorFrom(err));
    }
  };

  const handleProjectCreated = (newProject: Project) => {
    setProjects((prev) => [newProject, ...prev]);
    setShellProjects((prev) => [newProject, ...prev]);
    setCurrentProject(newProject);
  };

  const orgFilteredHub = projects.filter(
    (project) => project.orgId === shellOrg.id,
  );
  const orgFilteredShell = shellProjects.filter(
    (project) => project.orgId === shellOrg.id,
  );

  if (isUiShowcaseRoute) {
    return (
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
            <AsyncState
              state="loading"
              variant="compact"
              loadingLabel="正在加载组件展示…"
            />
          </div>
        }
      >
        <UiShowcasePage
          onBack={() => {
            window.location.hash = `#/org${demo ? "?demo=fixture" : ""}`;
          }}
        />
      </Suspense>
    );
  }

  if (activeScope === "org") {
    const sidebarProps = {
      currentOrg: shellOrg,
      organizations: organizations.length ? organizations : [shellOrg],
      user: auth.user,
      activeNav: activeOrgNav,
      canSwitchOrganization: activeOrgNav === "projects",
      counts: {
        // An in-flight or failed project read must not render as "0".
        projects: loading || hubError ? undefined : orgFilteredHub.length,
        teams: orgCounts.teams,
        members: orgCounts.members,
        oidc: orgCounts.oidc,
      },
      initialOrgSwitcherOpen: initialSwitcherOpen,
      onSelectNav: navigateOrganization,
      onSelectOrg: (org: Organization) => void handleSelectOrg(org),
    };
    return (
      <div className="console-shell console-palette flex h-full flex-col overflow-hidden bg-background text-foreground">
        <TopBar
          user={auth.user}
          currentOrg={shellOrg}
          currentProject={null}
          activeScope="org"
          pageTitle={
            activeOrgNav === "projects"
              ? "项目中心"
              : ORG_NAV_ITEMS.find(({ id }) => id === activeOrgNav)?.label
          }
          onNavigateToHub={handleNavigateToHub}
          onOpenNavDrawer={() => setOrgDrawerOpen(true)}
          onBeforeLogout={() => organizationSettingsLeave.current?.() !== false}
        />
        <div className="flex flex-1 overflow-hidden">
          <OrgSidebar
            {...sidebarProps}
            collapsed={effectiveSidebarCollapsed}
            onToggleCollapse={toggleSidebar}
            className="hidden lg:flex"
          />
          <NavigationDrawer
            label="组织导航"
            open={orgDrawerOpen}
            onClose={() => setOrgDrawerOpen(false)}
          >
            <OrgSidebar {...sidebarProps} collapsed={false} className="flex" />
          </NavigationDrawer>
          {activeOrgNav === "settings" ? (
            <OrganizationSettings
              scope={demo ? null : auth.session}
              href={organizationHref}
              navigate={navigateOrganization}
              registerLeave={registerOrganizationSettingsLeave}
              demo={demo}
            />
          ) : activeOrgNav === "integrations" ? (
            <IdentityIntegration currentOrg={shellOrg} demo={demo} />
          ) : activeOrgNav === "tokens" ? (
            <ApiTokensView currentOrg={shellOrg} demo={demo} />
          ) : activeOrgNav === "teams" ? (
            <TeamsHub
              currentOrg={shellOrg}
              projects={orgFilteredHub}
              demo={demo}
            />
          ) : activeOrgNav === "members" ? (
            <OrganizationMembersView currentOrg={shellOrg} demo={demo} />
          ) : activeOrgNav === "runtimes" ? (
            <OrganizationSiteRuntimesView
              currentOrg={shellOrg}
              demo={demo}
              canManage={demo || auth.session?.role === "administrator"}
              href={organizationHref}
            />
          ) : activeOrgNav === "notifications" ? (
            <OrganizationNotificationsView
              currentOrg={shellOrg}
              demo={demo}
              canManage={demo || auth.session?.role === "administrator"}
            />
          ) : (
            <ProjectHub
              currentOrg={shellOrg}
              projects={orgFilteredHub}
              loading={loading}
              error={hubError}
              enterError={enterError}
              demo={demo}
              onConnectRequest={() => void auth.refresh()}
              initialSearchTerm={initialSearchTerm}
              initialCreateModalOpen={initialCreateModalOpen}
              onEnterProject={(project) => void handleEnterProject(project)}
              onProjectCreated={handleProjectCreated}
              onRetry={() => void loadProjectsForOrg(shellOrg.id)}
              projectService={service}
            />
          )}
        </div>
      </div>
    );
  }

  if (!demo && (!currentProject.id || currentProject.orgId !== shellOrg.id)) {
    const pending = loading || settledProjectOrg !== shellOrg.id;
    return (
      <main className="console-page flex-1 overflow-auto">
        {pending ? (
          <AsyncState
            state="loading"
            variant="page"
            loadingLabel="正在读取项目…"
          />
        ) : (
          <AsyncState
            state="error"
            variant="page"
            error={hubError}
            title={hubError ? "无法读取项目列表" : "项目不存在或不可访问"}
            primaryAction={
              hubError
                ? {
                    label: "重试加载",
                    onClick: () => void loadProjectsForOrg(shellOrg.id),
                  }
                : undefined
            }
            secondaryAction={{
              label: "返回项目中心",
              onClick: handleNavigateToHub,
            }}
          />
        )}
      </main>
    );
  }

  return (
    <>
      <ProjectAppShell
        demo={demo}
        currentOrg={shellOrg}
        currentProject={currentProject}
        projects={orgFilteredShell}
        user={auth.user}
        organizationAdministrator={
          demo || auth.session?.role === "administrator"
        }
        activeRoute={activeProjectRoute}
        parsedRoute={parsedRoute}
        initialSwitcherOpen={initialSwitcherOpen}
        initialCreateOpen={initialCreateModalOpen}
        initialSpaceId={initialSpaceId}
        initialSpaceTab={initialSpaceTab}
        registerSpaceSettingsLeave={registerSpaceSettingsLeave}
        onSyncRouteFromHash={() => applyParsedHash(window.location.hash)}
        onSelectRoute={handleSelectProjectRoute}
        onSelectProject={handleSelectProject}
        onNavigateToHub={handleNavigateToHub}
        onOpenCreateProject={() => setShellCreateModalOpen(true)}
      />

      <CreateProjectModal
        currentOrg={shellOrg}
        isOpen={shellCreateModalOpen}
        onClose={() => setShellCreateModalOpen(false)}
        projectService={service}
        onSuccess={(created) => {
          handleProjectCreated(created);
          void handleEnterProject(created);
        }}
      />
    </>
  );
};
