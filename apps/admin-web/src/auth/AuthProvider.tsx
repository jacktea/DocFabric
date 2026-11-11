import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { FIXTURE_ORGS, FIXTURE_USER } from "../fixtures/mockData.ts";
import {
  authService,
  type AuthOrganization,
  type AuthSession,
  type OrganizationRole,
  type PasswordLoginResult,
} from "../services/authService.ts";
import { PASSWORD_CHANGE_EVENT, UNAUTHORIZED_EVENT } from "../services/http.ts";
import type { OperatorUser, Organization } from "../types.ts";

export type AuthStatus =
  | "loading"
  | "anonymous"
  | "authenticated"
  | "must_change"
  | "error";

export const ORG_ROLE_LABELS: Record<OrganizationRole, string> = {
  administrator: "组织管理员",
  editor: "编辑者",
  reviewer: "审核者",
  viewer: "查看者",
};

export function organizationRoleLabel(
  role: OrganizationRole | undefined,
): string {
  return role ? ORG_ROLE_LABELS[role] : "组织成员";
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length > 1) {
    return parts
      .slice(0, 2)
      .map((part) => part[0] ?? "")
      .join("")
      .toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function operatorUser(session: AuthSession): OperatorUser {
  const role =
    session.role === "administrator"
      ? "admin"
      : session.role === "editor" ||
          session.role === "reviewer" ||
          session.role === "viewer"
        ? session.role
        : "viewer";
  return {
    name: session.displayName,
    initials: initialsOf(session.displayName),
    englishName: session.displayName,
    email: session.email ?? "",
    title: organizationRoleLabel(session.role),
    role,
  };
}

function organizationModel(item: AuthOrganization): Organization {
  return {
    id: item.organizationId,
    name: item.name,
    fullName: item.name,
    plan: "已登录",
    projectsCount: 0,
    membersCount: 0,
    isCurrent: item.current,
  };
}

function demoSession(): AuthSession {
  const org = FIXTURE_ORGS[0];
  return {
    principalId: "demo-user",
    displayName: FIXTURE_USER.name,
    email: FIXTURE_USER.email,
    organizationId: org.id,
    organizationName: org.fullName,
    role: "administrator",
    authMethod: "password",
    mustChangePassword: false,
    expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
  };
}

function demoOrganizations(): AuthOrganization[] {
  return FIXTURE_ORGS.map((org, index) => ({
    organizationId: org.id,
    name: org.fullName,
    role: "administrator",
    current: index === 0,
  }));
}

interface AuthContextValue {
  status: AuthStatus;
  session: AuthSession | null;
  organizations: AuthOrganization[];
  organizationModels: Organization[];
  user: OperatorUser;
  demo: boolean;
  error: string | null;
  login: (email: string, password: string) => Promise<PasswordLoginResult>;
  selectOrganization: (
    selectionToken: string,
    organizationId: string,
  ) => Promise<void>;
  switchOrganization: (organizationId: string) => Promise<void>;
  changePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const demoUser: OperatorUser = {
  ...FIXTURE_USER,
};

const AuthContext = createContext<AuthContextValue>({
  status: "loading",
  session: null,
  organizations: [],
  organizationModels: [],
  user: demoUser,
  demo: false,
  error: null,
  login: async () => {
    throw new Error("auth provider not mounted");
  },
  selectOrganization: async () => {},
  switchOrganization: async () => {},
  changePassword: async () => {},
  logout: async () => {},
  refresh: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const demo = window.location.hash.includes("demo=fixture");
  const [status, setStatus] = useState<AuthStatus>(
    demo ? "authenticated" : "loading",
  );
  const [session, setSession] = useState<AuthSession | null>(
    demo ? demoSession() : null,
  );
  const [organizations, setOrganizations] = useState<AuthOrganization[]>(
    demo ? demoOrganizations() : [],
  );
  const [error, setError] = useState<string | null>(null);

  const applySession = useCallback((next: AuthSession) => {
    setSession(next);
    setStatus(
      next.mustChangePassword && next.authMethod === "password"
        ? "must_change"
        : "authenticated",
    );
    setError(null);
  }, []);

  const loadOrganizations = useCallback(async () => {
    if (demo) return;
    const items = await authService.listOrganizations();
    setOrganizations(items);
  }, [demo]);

  const refresh = useCallback(async () => {
    if (demo) {
      applySession(demoSession());
      setOrganizations(demoOrganizations());
      return;
    }
    try {
      const next = await authService.getSession();
      if (!next) {
        setSession(null);
        setStatus("anonymous");
        setOrganizations([]);
        return;
      }
      applySession(next);
      await loadOrganizations();
    } catch (err) {
      setError((err as Error).message);
      setStatus("error");
    }
  }, [applySession, demo, loadOrganizations]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onUnauthorized = () => {
      if (demo) return;
      setSession(null);
      setOrganizations([]);
      setStatus("anonymous");
    };
    const onPasswordChange = () => {
      if (demo) return;
      setStatus("must_change");
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    window.addEventListener(PASSWORD_CHANGE_EVENT, onPasswordChange);
    return () => {
      window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
      window.removeEventListener(PASSWORD_CHANGE_EVENT, onPasswordChange);
    };
  }, [demo]);

  const login = useCallback(
    async (email: string, password: string) => {
      const result = await authService.login(email, password);
      if (result.status === "authenticated") {
        applySession(result.session);
        await loadOrganizations();
      }
      return result;
    },
    [applySession, loadOrganizations],
  );

  const selectOrganization = useCallback(
    async (selectionToken: string, organizationId: string) => {
      const next = await authService.selectOrganization(
        selectionToken,
        organizationId,
      );
      applySession(next);
      await loadOrganizations();
    },
    [applySession, loadOrganizations],
  );

  const switchOrganization = useCallback(
    async (organizationId: string) => {
      if (demo) {
        setOrganizations((current) =>
          current.map((item) => ({
            ...item,
            current: item.organizationId === organizationId,
          })),
        );
        return;
      }
      const next = await authService.switchOrganization(organizationId);
      applySession(next);
      await loadOrganizations();
    },
    [applySession, demo, loadOrganizations],
  );

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      const next = await authService.changePassword(
        currentPassword,
        newPassword,
      );
      applySession(next);
      await loadOrganizations();
    },
    [applySession, loadOrganizations],
  );

  const logout = useCallback(async () => {
    try {
      if (!demo) await authService.logout();
    } finally {
      setSession(null);
      setOrganizations([]);
      setStatus("anonymous");
      window.location.hash = "#/login";
    }
  }, [demo]);

  const value = useMemo<AuthContextValue>(() => {
    const user = session ? operatorUser(session) : demoUser;
    return {
      status,
      session,
      organizations,
      organizationModels: organizations.map(organizationModel),
      user,
      demo,
      error,
      login,
      selectOrganization,
      switchOrganization,
      changePassword,
      logout,
      refresh,
    };
  }, [
    status,
    session,
    organizations,
    demo,
    error,
    login,
    selectOrganization,
    switchOrganization,
    changePassword,
    logout,
    refresh,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
