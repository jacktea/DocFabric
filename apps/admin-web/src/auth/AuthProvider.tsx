import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  authService,
  type AuthOrganization,
  type AuthSession,
  type OrganizationRole,
  type PasswordLoginResult,
} from "../services/authService.ts";
import {
  PASSWORD_CHANGE_EVENT,
  UNAUTHORIZED_EVENT,
  setHttpPrincipal,
} from "../services/http.ts";
import type { OperatorUser, Organization } from "../types.ts";
import { demoServices, loadDemoServices } from "../services/demoServices.ts";

export type AuthStatus =
  "loading" | "anonymous" | "authenticated" | "must_change" | "error";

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
    username: session.username,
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
  const data = demoServices().data;
  const org = data.organizations[0];
  return {
    principalId: "demo-user",
    displayName: data.user.name,
    email: data.user.email,
    organizationId: org.id,
    organizationName: org.fullName,
    role: "administrator",
    authMethod: "password",
    mustChangePassword: false,
    expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
  };
}

function demoOrganizations(): AuthOrganization[] {
  return demoServices().data.organizations.map((org, index) => ({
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
  login: (identifier: string, password: string) => Promise<PasswordLoginResult>;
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
  refreshOrganizationNames: () => Promise<void>;
}

const demoUser: OperatorUser = {
  name: "访客",
  initials: "访",
  englishName: "Guest",
  email: "",
  title: "演示模式",
  role: "viewer",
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
  refreshOrganizationNames: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const demo = window.location.hash.includes("demo=fixture");
  // P8-T021: demo mode also starts in `loading`; the fixture bundle is
  // fetched dynamically before any fixture Organization/session is rendered.
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [session, setSession] = useState<AuthSession | null>(null);
  const [organizations, setOrganizations] = useState<AuthOrganization[]>([]);
  const [error, setError] = useState<string | null>(null);
  const currentSession = useRef(session);

  const applySession = useCallback((next: AuthSession) => {
    currentSession.current = next;
    // P8-T016: every shared read cache is keyed by the authenticated principal.
    setHttpPrincipal(next.principalId);
    setSession(next);
    setStatus(
      next.mustChangePassword && next.authMethod === "password"
        ? "must_change"
        : "authenticated",
    );
    setError(null);
  }, []);

  const clearSession = useCallback(() => {
    currentSession.current = null;
    setHttpPrincipal(null);
    setSession(null);
    setOrganizations([]);
    setStatus("anonymous");
  }, []);

  const loadOrganizations = useCallback(async () => {
    if (demo) return;
    const items = await authService.listOrganizations();
    setOrganizations(items);
  }, [demo]);

  const refresh = useCallback(async () => {
    if (demo) {
      try {
        await loadDemoServices();
        applySession(demoSession());
        setOrganizations(demoOrganizations());
      } catch (err) {
        setError((err as Error).message);
        setStatus("error");
      }
      return;
    }
    try {
      const next = await authService.getSession();
      if (!next) {
        clearSession();
        return;
      }
      applySession(next);
      await loadOrganizations();
    } catch (err) {
      setError((err as Error).message);
      setStatus("error");
    }
  }, [applySession, clearSession, demo, loadOrganizations]);

  const refreshOrganizationNames = useCallback(async () => {
    const expected = currentSession.current;
    if (demo || !expected) return;
    const [sessionResult, listResult] = await Promise.allSettled([
      authService.getSession(),
      authService.listOrganizations(),
    ]);
    if (currentSession.current !== expected) return;
    if (sessionResult.status === "rejected") throw sessionResult.reason;
    const next = sessionResult.value;
    if (!next) {
      clearSession();
      return;
    }
    if (
      next.organizationId !== expected.organizationId ||
      next.principalId !== expected.principalId
    ) {
      setOrganizations([]);
    }
    applySession(next);
    if (listResult.status === "rejected") throw listResult.reason;
    if (
      !listResult.value.some(
        (item) => item.current && item.organizationId === next.organizationId,
      )
    ) {
      throw new Error("Organization session changed during refresh");
    }
    setOrganizations(listResult.value);
  }, [applySession, clearSession, demo]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onUnauthorized = () => {
      if (demo) return;
      clearSession();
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
  }, [clearSession, demo]);

  const login = useCallback(
    async (identifier: string, password: string) => {
      const result = await authService.login(identifier, password);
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
      clearSession();
      window.location.hash = "#/login";
    }
  }, [clearSession, demo]);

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
      refreshOrganizationNames,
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
    refreshOrganizationNames,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
