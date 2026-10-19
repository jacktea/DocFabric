import React, { useState, useEffect } from "react";
import type { Organization, Project } from "./types";
import {
  FIXTURE_USER,
  FIXTURE_ORGS,
  FIXTURE_PROJECTS,
} from "./fixtures/mockData";
import { TopBar } from "./components/layout/TopBar";
import { OrgSidebar } from "./components/layout/OrgSidebar";
import { ProjectHub } from "./components/hub/ProjectHub";
import { ProjectAppShell } from "./components/shell/ProjectAppShell";

export const App: React.FC = () => {
  const [organizations, setOrganizations] =
    useState<Organization[]>(FIXTURE_ORGS);
  const [currentOrg, setCurrentOrg] = useState<Organization>(FIXTURE_ORGS[0]);
  const [projects] = useState<Project[]>(FIXTURE_PROJECTS);
  const [currentProject, setCurrentProject] = useState<Project>(
    FIXTURE_PROJECTS[0],
  );
  const [activeScope, setActiveScope] = useState<"org" | "project">("project");
  const [activeProjectRoute, setActiveProjectRoute] =
    useState<string>("overview");
  const [activeOrgNav, setActiveOrgNav] = useState<string>("projects");
  const [initialSwitcherOpen, setInitialSwitcherOpen] = useState(false);
  const [initialSearchTerm, setInitialSearchTerm] = useState("");

  // Synchronize with URL hash for reproducible testing & navigation
  useEffect(() => {
    const parseHash = () => {
      const rawHash = window.location.hash.replace(/^#\/?/, "");
      const [path, queryString] = rawHash.split("?");
      const searchParams = new URLSearchParams(queryString || "");

      const switcherParam = searchParams.get("switcher") === "open";
      setInitialSwitcherOpen(switcherParam);

      const searchParam = searchParams.get("search") || "";
      setInitialSearchTerm(searchParam);

      if (!path || path.startsWith("org")) {
        setActiveScope("org");
      } else if (path.startsWith("project")) {
        setActiveScope("project");
        const parts = path.split("/");
        if (parts[1]) {
          const match = projects.find(
            (p) =>
              p.name.toLowerCase() === parts[1].toLowerCase() ||
              p.id === parts[1],
          );
          if (match) setCurrentProject(match);
        }
        if (parts[2]) {
          setActiveProjectRoute(parts[2]);
        }
      }
    };

    parseHash();
    window.addEventListener("hashchange", parseHash);
    return () => window.removeEventListener("hashchange", parseHash);
  }, [projects]);

  // Navigate to Project App Shell
  const handleEnterProject = (project: Project) => {
    setCurrentProject(project);
    setActiveScope("project");
    setActiveProjectRoute("overview");
    window.location.hash = `/project/${project.name.toLowerCase()}/overview`;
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
    setOrganizations((prev) =>
      prev.map((o) => ({ ...o, isCurrent: o.id === org.id })),
    );
  };

  // Render Hub Scope
  if (activeScope === "org") {
    return (
      <div className="h-full flex flex-col overflow-hidden bg-slate-50">
        <TopBar
          user={FIXTURE_USER}
          currentOrg={currentOrg}
          currentProject={null}
          activeScope="org"
          pageTitle="项目中心"
          onNavigateToHub={handleNavigateToHub}
        />
        <div className="flex-1 flex overflow-hidden">
          <OrgSidebar
            currentOrg={currentOrg}
            organizations={organizations}
            user={FIXTURE_USER}
            activeNav={activeOrgNav}
            initialOrgSwitcherOpen={initialSwitcherOpen}
            onSelectNav={setActiveOrgNav}
            onSelectOrg={handleSelectOrg}
          />
          <ProjectHub
            currentOrg={currentOrg}
            projects={projects.filter(
              (p) => p.orgId === currentOrg.id || currentOrg.id === "org-1",
            )}
            initialSearchTerm={initialSearchTerm}
            onEnterProject={handleEnterProject}
          />
        </div>
      </div>
    );
  }

  // Render Project Scope (Unified Project App Shell)
  return (
    <ProjectAppShell
      currentOrg={currentOrg}
      currentProject={currentProject}
      projects={projects.filter(
        (p) => p.orgId === currentOrg.id || currentOrg.id === "org-1",
      )}
      user={FIXTURE_USER}
      activeRoute={activeProjectRoute}
      initialSwitcherOpen={initialSwitcherOpen}
      onSelectRoute={handleSelectProjectRoute}
      onSelectProject={handleSelectProject}
      onNavigateToHub={handleNavigateToHub}
    />
  );
};
