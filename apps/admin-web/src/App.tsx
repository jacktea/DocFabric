import React, { useState, useEffect, useCallback, useMemo } from "react";
import type { Organization, Project } from "./types.ts";
import {
  FIXTURE_USER,
  FIXTURE_ORGS,
  FIXTURE_PROJECTS,
} from "./fixtures/mockData.ts";
import {
  defaultProjectService,
  HttpProjectService,
  type ProjectService,
} from "./services/projectService.ts";
import { TopBar } from "./components/layout/TopBar.tsx";
import { OrgSidebar } from "./components/layout/OrgSidebar.tsx";
import { ProjectHub } from "./components/hub/ProjectHub.tsx";
import { TeamsHub } from "./components/teams/TeamsHub.tsx";
import { OrganizationMembersView } from "./components/organizations/OrganizationMembersView.tsx";
import { IdentityIntegration } from "./components/identity/IdentityIntegration.tsx";
import { ProjectAppShell } from "./components/shell/ProjectAppShell.tsx";
import { CreateProjectModal } from "./components/hub/CreateProjectModal.tsx";
import { CoreConnectDialog } from "./components/common/CoreConnectDialog.tsx";
import {
  CoreConnectionProvider,
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
  type CoreConnection,
} from "./components/common/CoreConnection.tsx";
import {
  viewErrorFrom,
  type ViewError,
} from "./components/common/listStates.ts";

/**
 * App shell entry. P2-EXIT remediation S1: the Project Hub defaults to the
 * real Core (listProjects/createProject/getProject) and keeps the offline
 * fixture journey behind ?demo=fixture. Organization enumeration has no
 * OpenAPI 0.11.0 operation, so the hub takes an explicit Organization ID.
 *
 * The Core connection lives at the app level (CoreConnectionProvider): the
 * credential is entered once and every view derives its Http services from
 * the same in-memory connection instead of prompting per feature.
 */
export const App: React.FC = () => (
  <CoreConnectionProvider>
    <AppRoot />
  </CoreConnectionProvider>
);

const AppRoot: React.FC = () => {
  const { connection, connect } = useCoreConnection();
  const [organizationId, setOrganizationId] = useState("");
  const [demoRequested, setDemoRequested] = useState(() =>
    window.location.hash.includes("demo=fixture"),
  );
  const demo = demoRequested && connection === null;
  const service = useMemo<ProjectService>(
    () =>
      demo
        ? defaultProjectService
        : new HttpProjectService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          ),
    [demo, connection],
  );
  // Hub list (real Core by default; fixture in demo mode).
  const [projects, setProjects] = useState<Project[]>([]);
  // Shell projects: real list once connected, fixture shell identity for
  // direct project routes before the hub connects.
  const [shellProjects, setShellProjects] =
    useState<Project[]>(FIXTURE_PROJECTS);
  const [currentOrg, setCurrentOrg] = useState<Organization>(FIXTURE_ORGS[0]);
  const [connectedOrg, setConnectedOrg] = useState<Organization | null>(null);
  const [currentProject, setCurrentProject] = useState<Project>(
    FIXTURE_PROJECTS[0],
  );
  const [activeScope, setActiveScope] = useState<"org" | "project">("project");
  const [activeProjectRoute, setActiveProjectRoute] =
    useState<string>("overview");
  const [activeOrgNav, setActiveOrgNav] = useState<string>("projects");
  const [initialSwitcherOpen, setInitialSwitcherOpen] = useState(false);
  const [initialSearchTerm, setInitialSearchTerm] = useState("");
  const [initialCreateModalOpen, setInitialCreateModalOpen] = useState(false);
  const [initialSpaceId, setInitialSpaceId] = useState<string | null>(null);
  const [initialSpaceTab, setInitialSpaceTab] = useState<
    "overview" | "structure" | "permissions" | "settings"
  >("overview");
  const [shellCreateModalOpen, setShellCreateModalOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hubError, setHubError] = useState<ViewError | null>(null);
  const [enterError, setEnterError] = useState<ViewError | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);

  // Load Projects for the connected/explicit organization.
  const loadProjectsForOrg = useCallback(
    async (orgId: string, activeService: ProjectService = service) => {
      setLoading(true);
      setHubError(null);
      try {
        const res = await activeService.listProjects(orgId);
        setProjects(res.projects);
        if (!activeService.demo) {
          setShellProjects(res.projects);
          const org: Organization = {
            id: orgId,
            name: orgId,
            fullName: orgId,
            plan: "由连接配置提供（无组织枚举操作）",
            projectsCount: res.projects.length,
            membersCount: 0,
            isCurrent: true,
          };
          setConnectedOrg(org);
          setCurrentOrg(org);
        }
      } catch (err) {
        setHubError(viewErrorFrom(err));
      } finally {
        setLoading(false);
      }
    },
    [service],
  );

  // Synchronize with URL hash for reproducible testing & navigation
  useEffect(() => {
    const parseHash = () => {
      const rawHash = window.location.hash.replace(/^#\/?/, "");
      const [path, queryString] = rawHash.split("?");
      const searchParams = new URLSearchParams(queryString || "");

      const demoParam = searchParams.get("demo") === "fixture";
      const explicitOrg =
        searchParams.get("organizationId") ?? searchParams.get("orgId");
      if (explicitOrg) setOrganizationId(explicitOrg);

      const switcherParam = searchParams.get("switcher") === "open";
      setInitialSwitcherOpen(switcherParam);

      const createParam = searchParams.get("create") === "open";
      setInitialCreateModalOpen(createParam);

      const searchParam = searchParams.get("search") || "";
      setInitialSearchTerm(searchParam);

      const spaceIdParam = searchParams.get("spaceId");
      setInitialSpaceId(spaceIdParam);

      const tabParam = searchParams.get("tab");
      if (
        tabParam === "overview" ||
        tabParam === "structure" ||
        tabParam === "permissions" ||
        tabParam === "settings"
      ) {
        setInitialSpaceTab(tabParam);
      } else {
        setInitialSpaceTab("overview");
      }

      const orgNavParam = searchParams.get("orgNav");
      if (orgNavParam) setActiveOrgNav(orgNavParam);

      if (!path || path.startsWith("org")) {
        setActiveScope("org");
      } else if (path.startsWith("project")) {
        setActiveScope("project");
        const parts = path.split("/");
        if (parts[1]) {
          // Hash segments arrive percent-encoded for non-ASCII names/spaces.
          const routeName = (() => {
            try {
              return decodeURIComponent(parts[1]);
            } catch {
              return parts[1];
            }
          })();
          const match = shellProjects.find(
            (p) =>
              p.name.toLowerCase() === routeName.toLowerCase() ||
              p.id === parts[1],
          );
          if (match) setCurrentProject(match);
        }
        if (parts[2]) {
          setActiveProjectRoute(parts[2]);
        }
      }

      if (demoParam !== demoRequested) {
        setDemoRequested(demoParam);
      }
    };

    parseHash();
    window.addEventListener("hashchange", parseHash);
    return () => window.removeEventListener("hashchange", parseHash);
  }, [shellProjects, demoRequested]);

  // Real-mode initial read: with an explicit Organization ID and no credential
  // the Core answers a real 401 (rendered by the shared refusal state).
  useEffect(() => {
    if (service.demo) {
      void loadProjectsForOrg("org-1", service);
      return;
    }
    if (!organizationId) return;
    void loadProjectsForOrg(organizationId, service);
  }, [service, organizationId, loadProjectsForOrg]);

  // Navigate to Project App Shell (getProject confirms the exact projectId)
  const handleEnterProject = async (project: Project) => {
    setEnterError(null);
    try {
      const confirmed = await service.getProject(project.id);
      setCurrentProject(confirmed);
      setActiveScope("project");
      setActiveProjectRoute("overview");
      window.location.hash = `/project/${confirmed.name.toLowerCase()}/overview`;
    } catch (err) {
      setEnterError(viewErrorFrom(err));
    }
  };

  // Navigate to Organization Project Hub
  const handleNavigateToHub = () => {
    setActiveScope("org");
    window.location.hash = "/org";
  };

  // Select project within Project Shell
  const handleSelectProject = (project: Project) => {
    setCurrentProject(project);
    window.location.hash = `/project/${project.name.toLowerCase()}/${activeProjectRoute}`;
  };

  // Select route inside Project Shell
  const handleSelectProjectRoute = (routeId: string) => {
    setActiveProjectRoute(routeId);
    window.location.hash = `/project/${currentProject.name.toLowerCase()}/${routeId}`;
  };

  // Select organization (Hub scope only)
  const handleSelectOrg = (org: Organization) => {
    setCurrentOrg(org);
    loadProjectsForOrg(org.id);
  };

  // Handle Project Created (from Hub or Shell)
  const handleProjectCreated = (newProject: Project) => {
    setProjects((prev) => [newProject, ...prev]);
    setShellProjects((prev) => [newProject, ...prev]);
    setCurrentProject(newProject);
  };

  const organizations = useMemo(() => {
    if (demo) return FIXTURE_ORGS;
    return connectedOrg ? [connectedOrg] : [];
  }, [demo, connectedOrg]);

  const shellOrg = demo ? currentOrg : (connectedOrg ?? currentOrg);

  const hubProjects = projects;
  const shellList = demo && projects.length > 0 ? projects : shellProjects;

  const orgFilteredHub = hubProjects.filter(
    (p) => p.orgId === shellOrg.id || shellOrg.id === "org-1",
  );
  const orgFilteredShell = shellList.filter(
    (p) => p.orgId === shellOrg.id || shellOrg.id === "org-1",
  );

  const handleConnect = (next: CoreConnection) => {
    const org = next.organizationId?.trim() || organizationId;
    setOrganizationId(org);
    connect(next);
    setConnectOpen(false);
    // The derived `service` follows the shared connection; the
    // [service, organizationId] effect reloads the hub for the new org.
  };

  // Render Hub Scope
  if (activeScope === "org") {
    return (
      <div className="h-full flex flex-col overflow-hidden bg-slate-50">
        <TopBar
          user={FIXTURE_USER}
          currentOrg={shellOrg}
          currentProject={null}
          activeScope="org"
          pageTitle="项目中心"
          onNavigateToHub={handleNavigateToHub}
        />
        <div className="flex-1 flex overflow-hidden">
          <OrgSidebar
            currentOrg={shellOrg}
            organizations={organizations.length ? organizations : [shellOrg]}
            user={FIXTURE_USER}
            activeNav={activeOrgNav}
            initialOrgSwitcherOpen={initialSwitcherOpen}
            onSelectNav={setActiveOrgNav}
            onSelectOrg={handleSelectOrg}
          />
          {activeOrgNav === "integrations" ? (
            <IdentityIntegration currentOrg={shellOrg} demo={demo} />
          ) : activeOrgNav === "teams" ? (
            <TeamsHub
              currentOrg={shellOrg}
              projects={orgFilteredHub}
              demo={demo}
            />
          ) : activeOrgNav === "members" ? (
            <OrganizationMembersView currentOrg={shellOrg} demo={demo} />
          ) : (
            <ProjectHub
              currentOrg={shellOrg}
              projects={orgFilteredHub}
              loading={loading}
              error={hubError}
              enterError={enterError}
              demo={demo}
              organizationId={organizationId}
              onConnectRequest={() => setConnectOpen(true)}
              initialSearchTerm={initialSearchTerm}
              initialCreateModalOpen={initialCreateModalOpen}
              onEnterProject={(p) => void handleEnterProject(p)}
              onProjectCreated={handleProjectCreated}
              onRetry={() =>
                void loadProjectsForOrg(organizationId || shellOrg.id)
              }
              projectService={service}
            />
          )}
        </div>
        {connectOpen && (
          <CoreConnectDialog
            requireOrganization
            initialOrganizationId={organizationId}
            onClose={() => setConnectOpen(false)}
            onConnect={handleConnect}
            note="Project Hub 使用 listProjects/createProject/getProject；不存在的项目与无权项目同形 404。"
          />
        )}
      </div>
    );
  }

  // Render Project Scope (Unified Project App Shell)
  return (
    <>
      <ProjectAppShell
        currentOrg={shellOrg}
        currentProject={currentProject}
        projects={orgFilteredShell}
        user={FIXTURE_USER}
        activeRoute={activeProjectRoute}
        initialSwitcherOpen={initialSwitcherOpen}
        initialCreateOpen={initialCreateModalOpen}
        initialSpaceId={initialSpaceId}
        initialSpaceTab={initialSpaceTab}
        onSelectRoute={handleSelectProjectRoute}
        onSelectProject={handleSelectProject}
        onNavigateToHub={handleNavigateToHub}
        onOpenCreateProject={() => setShellCreateModalOpen(true)}
      />

      {/* 新建项目 Modal (从 Project Switcher 触发时) */}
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
      {connectOpen && (
        <CoreConnectDialog
          requireOrganization
          initialOrganizationId={organizationId}
          onClose={() => setConnectOpen(false)}
          onConnect={handleConnect}
        />
      )}
    </>
  );
};
