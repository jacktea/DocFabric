export interface Organization {
  id: string;
  name: string;
  fullName: string;
  plan: string;
  badge?: string;
  projectsCount: number;
  membersCount: number;
  isCurrent?: boolean;
}

export interface ProjectSite {
  id: string;
  name: string;
  type:
    | "help_center"
    | "developer_portal"
    | "internal_kb"
    | "community"
    | "console";
  status: "active" | "draft";
}

export interface Project {
  id: string;
  orgId: string;
  code: string;
  name: string;
  version: string;
  description: string;
  team: string;
  contentCount: number;
  sitesCount: number;
  sites: ProjectSite[];
  risksCount: number;
  membersCount: number;
  lastVisited: string;
  lastUpdated: string;
  starred?: boolean;
  status: "active" | "archived";
}

export interface OperatorUser {
  name: string;
  initials: string;
  englishName: string;
  email: string;
  title: string;
  role: "admin" | "editor" | "reviewer" | "viewer";
}

export type ProjectNavSection =
  | "overview"
  | "content"
  | "knowledge"
  | "operations"
  | "management";

export interface ProjectNavItem {
  id: string;
  label: string;
  icon: string;
  count?: number;
  section: ProjectNavSection;
  path: string;
}

export type OrgNavSection = "workspace" | "settings";

export interface OrgNavItem {
  id: string;
  label: string;
  icon: string;
  badge?: string;
  section: OrgNavSection;
  path: string;
}
